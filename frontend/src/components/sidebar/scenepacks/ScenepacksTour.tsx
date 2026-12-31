import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useUIStateStore } from "../../../stores/UIStore";
import { useScenepacksStore, type ScenepacksState } from "../../../stores/scenepackStore";
import { useAppStateStore } from "../../../stores/appStore";
import { R2_TUTORIAL_BASE, TUTORIAL_CLIPS } from "../../../features/sceneScout/tutorialDemo";
import { SpotlightTour, type TourStep } from "../../common/SpotlightTour";

/** Interactive hands-on walkthrough for Scenepacks using R2 tutorial clips in an isolated sandbox */
export function ScenepacksTour() {
  const setTourSeen = useUIStateStore((s) => s.setTourSeen);
  const setSidebarEnabled = useUIStateStore((s) => s.setSidebarEnabled);
  const setPreviewCollapsed = useUIStateStore((s) => s.setPreviewCollapsed);

  const scenepacks = useScenepacksStore((s) => s.scenepacks);
  const openedScenepackId = useScenepacksStore((s) => s.openedScenepackId);
  const focusedClipId = useAppStateStore((s) => s.focusedClipId);

  const savedRef = useRef<ScenepacksState | null>(null);
  const seededPackIdRef = useRef<string | null>(null);
  const [sandboxReady, setSandboxReady] = useState(false);
  // Post-preview info steps: 0 = preview & export, 1 = adding clips & organizing
  const [infoOffset, setInfoOffset] = useState(0);
  // opens on a centered welcome card (like getting started); the spotlight steps follow
  const [introDone, setIntroDone] = useState(false);

  const restoreSandbox = useCallback(() => {
    if (!savedRef.current) return;
    const snap = savedRef.current;
    savedRef.current = null;
    seededPackIdRef.current = null;
    useScenepacksStore.setState({
      scenepacks: snap.scenepacks,
      scenepackFolders: snap.scenepackFolders,
      selectedScenepackId: snap.selectedScenepackId,
      selectedScenepackFolderId: snap.selectedScenepackFolderId,
      openedScenepackId: snap.openedScenepackId,
      activeTargetScenepackId: snap.activeTargetScenepackId,
      tourActive: false,
    });
  }, []);

  const finish = useCallback(() => {
    restoreSandbox();
    setTourSeen("scenepacks", true);
  }, [restoreSandbox, setTourSeen]);

  // Enter isolated sandbox on mount, restore real scenepacks on unmount
  useEffect(() => {
    setSidebarEnabled(true);
    setPreviewCollapsed(false);
    setInfoOffset(0);

    const s = useScenepacksStore.getState();
    savedRef.current = {
      scenepacks: s.scenepacks,
      scenepackFolders: s.scenepackFolders,
      selectedScenepackId: s.selectedScenepackId,
      selectedScenepackFolderId: s.selectedScenepackFolderId,
      openedScenepackId: s.openedScenepackId,
      activeTargetScenepackId: s.activeTargetScenepackId,
    };
    seededPackIdRef.current = null;

    useScenepacksStore.setState({
      scenepacks: [],
      scenepackFolders: [],
      selectedScenepackId: null,
      selectedScenepackFolderId: null,
      openedScenepackId: null,
      activeTargetScenepackId: null,
      tourActive: true,
    });
    useAppStateStore.getState().setFocusedClip(null);
    useAppStateStore.getState().setFocusedClipId(null);
    setSandboxReady(true);

    return () => {
      restoreSandbox();
    };
  }, [setSidebarEnabled, setPreviewCollapsed, restoreSandbox]);

  // As soon as the user creates their first sandbox scenepack, seed it with the 4 R2 sample clips
  useEffect(() => {
    if (!sandboxReady || scenepacks.length === 0) return;
    const firstPack = scenepacks[0];
    if (seededPackIdRef.current === firstPack.id) return;
    seededPackIdRef.current = firstPack.id;

    const addClip = useScenepacksStore.getState().addClipToScenepack;
    TUTORIAL_CLIPS.forEach((clip, idx) => {
      addClip(firstPack.id, {
        episodeId: `tutorial_ep_${clip.id}`,
        sceneIndex: idx + 1,
        input: clip.videoUrl,
        originalPath: clip.videoUrl,
        clipPath: clip.videoUrl,
        thumbnail: `${R2_TUTORIAL_BASE}/${clip.id}.jpg`,
        startSec: 0,
        endSec: clip.durationSec,
        sourceKind: "video",
      });
    });
  }, [sandboxReady, scenepacks]);

  // Derive current step from hands-on progress
  const packCreated = sandboxReady && scenepacks.length > 0;
  const packOpened = packCreated && openedScenepackId !== null;
  const previewDone = packOpened && focusedClipId !== null;
  const displayStep = !introDone ? 0 : 1 + (!packCreated ? 0 : !packOpened ? 1 : !previewDone ? 2 : 3 + infoOffset);

  // Gate on the live sandbox state and the real DOM, never on a useState flag: StrictMode's
  // double mount keeps state across its effect replay, so a boolean can read "ready" while the
  // pre-sandbox ui (real packs, top "+" button) is still painted. Until the sandbox's own
  // empty-state button exists there is nothing to measure - the highlight's first appearance
  // must be on "Create your first Scenepack", not a glide down from the top of the app
  const canMeasure = useCallback(() => {
    if (savedRef.current === null) return false;
    if (useScenepacksStore.getState().scenepacks.length > 0) return true;
    return document.querySelector('[data-scenepacks-tour="empty-create-btn"]') !== null;
  }, []);

  const steps = useMemo<TourStep[]>(
    () => [
      {
        id: "welcome",
        targets: [],
        title: "Welcome to Scenepacks",
        body: (
          <>
            <p style={{ margin: 0 }}>
              <b>Scenepacks</b> let you gather your favorite clips into one reusable collection, so you can free up space by deleting Library episodes and stay organized.
            </p>
            <p style={{ margin: "8px 0 0" }}>
              Add clips from <b>Library</b> or <b>Scene Scout</b>, drag them into the order you want, and organize
              packs into folders.
            </p>
            <p style={{ margin: "8px 0 0", fontSize: 12, opacity: 0.85 }}>
              This walkthrough runs in a sandbox with sample clips, so your real packs stay untouched.
            </p>
          </>
        ),
      },
      {
        id: "create-pack",
        targets: ["create-modal", "empty-create-btn", "create-btn"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "1. Create a Scenepack",
        body: (
          <>
            Click <b>Create your first Scenepack</b> in the sidebar and give it a name. We'll load 4 sample clips into
            it so you can try it out.
          </>
        ),
      },
      {
        id: "open-pack",
        targets: ["pack-list"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "2. Open Your Scenepack",
        body: (
          <>
            Click your new Scenepack in the sidebar to open it and view its clips in the grid.
          </>
        ),
      },
      {
        id: "hover-click-preview",
        targets: ["clips-grid"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "3. Hover & Click to Preview",
        body: (
          <>
            Hover over any clip tile to play it in the grid, or <b>click a clip</b> to open it in the Preview panel on
            the right.
          </>
        ),
      },
      {
        id: "preview-export",
        targets: ["preview-panel"],
        hideBack: true,
        title: "4. Preview & Export",
        body: (
          <>
            Your selected clip plays here in the <b>Preview</b> panel. Multi-select clips in the grid, toggle{" "}
            <b>Merge clips</b> if you want a single video, and click <b>Export Now</b>.
          </>
        ),
      },
      {
        id: "add-organize",
        targets: ["pack-list"],
        title: "5. Adding Clips & Organizing",
        body: (
          <>
            Right-click any clip in <b>Library</b> or <b>Scene Scout</b> and choose <b>Add to Scenepack</b> to collect
            scenes from different episodes. You can also drag clips to reorder them and organize packs into folders.
          </>
        ),
      },
    ],
    []
  );

  const handleIndexChange = useCallback((nextIndex: number) => {
    if (nextIndex === 0) {
      setIntroDone(false);
      return;
    }
    setIntroDone(true);
    // spotlight steps sit one behind the welcome card
    if (nextIndex >= 4) {
      setInfoOffset(nextIndex - 4);
    }
  }, []);

  return (
    <SpotlightTour
      steps={steps}
      dataAttr="data-scenepacks-tour"
      ariaLabel="Scenepacks walkthrough"
      index={displayStep}
      onIndexChange={handleIndexChange}
      canMeasure={canMeasure}
      disableArrowKeys
      cardWidth={370}
      onFinish={finish}
      labels={{
        finish: "Start using Scenepacks",
      }}
    />
  );
}

export default ScenepacksTour;
