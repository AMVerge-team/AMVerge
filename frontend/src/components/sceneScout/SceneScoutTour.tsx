import { useCallback, useEffect, useMemo, useState } from "react";

import { useUIStateStore } from "../../stores/UIStore";
import { useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useAppStateStore } from "../../stores/appStore";
import { TUTORIAL_CLIPS } from "../../features/sceneScout/tutorialDemo";
import { SpotlightTour, type TourStep } from "../common/SpotlightTour";

/** interactive in-ui walkthrough: hands-on core loop (steps 1-4) + spotlighted feature tour (steps 5-7) */
export function SceneScoutTour() {
  const setTourSeen = useUIStateStore((s) => s.setTourSeen);
  const setSidebarEnabled = useUIStateStore((s) => s.setSidebarEnabled);
  const setPreviewCollapsed = useUIStateStore((s) => s.setPreviewCollapsed);

  const tutorialStep = useSceneScoutStore((s) => s.tutorialStep);
  const startTutorial = useSceneScoutStore((s) => s.startTutorial);
  const endTutorial = useSceneScoutStore((s) => s.endTutorial);
  const setQuery = useSceneScoutStore((s) => s.setQuery);

  const focusedClipId = useAppStateStore((s) => s.focusedClipId);

  // post-preview info steps: 0 = preview & export, 1 = manage collections, 2 = match & toolbar
  const [infoOffset, setInfoOffset] = useState(0);

  const step = tutorialStep ?? 0;
  const previewDone = step === 3 && focusedClipId !== null;
  const displayStep = previewDone ? 4 + infoOffset : step;

  const finish = useCallback(() => {
    endTutorial();
    setTourSeen("sceneScout", true);
  }, [endTutorial, setTourSeen]);

  // enter sandbox tutorial mode on mount, restore real workspace on unmount
  useEffect(() => {
    setSidebarEnabled(true);
    setPreviewCollapsed(false);
    setInfoOffset(0);
    startTutorial();
    return () => {
      useSceneScoutStore.getState().endTutorial();
    };
  }, [setSidebarEnabled, setPreviewCollapsed, startTutorial]);

  // auto-focus the real search input when reaching step 3
  useEffect(() => {
    if (step !== 2) return;
    const timer = window.setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('[data-scout-tour="search-field"] input');
      input?.focus();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [step]);

  const fillRealSearch = useCallback(
    (prompt: string) => {
      setQuery(prompt);
      const input = document.querySelector<HTMLInputElement>('[data-scout-tour="search-field"] input');
      input?.focus();
    },
    [setQuery]
  );

  // wait until the sandbox render is live before measuring targets
  const canMeasure = useCallback(() => useSceneScoutStore.getState().tutorialStep !== null, []);

  const steps = useMemo<TourStep[]>(
    () => [
      {
        id: "create-collection",
        targets: ["create-modal", "hero-create-btn", "db-empty", "db-actions"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "1. Create a Collection",
        body: (
          <>
            Click <b>Create Collection</b> and name it for an anime series or clip pack. Everything runs{" "}
            <b>100% locally</b> on your computer, so your videos are never uploaded.
          </>
        ),
      },
      {
        id: "add-videos",
        targets: ["add-episodes-modal", "hero-add-btn", "add-episode"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "2. Add Videos & Detection Modes",
        body: (
          <>
            <p style={{ margin: 0 }}>
              Click <b>Add Videos</b>, select the sample clips from <b>From Library</b>, and click{" "}
              <b>Add to collection</b>.
            </p>
            <p style={{ margin: "8px 0 0", fontSize: 12, opacity: 0.85 }}>
              When importing from <b>From your computer</b>, you can pick <b>AI Scene Detection</b> (accurate cuts),{" "}
              <b>Keyframe Detection</b> (fast but less accurate), or <b>Skip detection</b> (treat each file as 1 scene).
            </p>
          </>
        ),
      },
      {
        id: "search-description",
        targets: ["search-field"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "3. Search by Description",
        body: (
          <>
            <p style={{ margin: 0 }}>
              Describe what happens in the scene in the highlighted search bar and press <b>Enter</b> (or click a
              suggestion to fill it):
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
              {TUTORIAL_CLIPS.map((clip) => (
                <button
                  key={clip.id}
                  type="button"
                  className="spotlight-tour-btn"
                  style={{ fontSize: 11, padding: "4px 8px" }}
                  onClick={() => fillRealSearch(clip.prompt)}
                >
                  "{clip.prompt}"
                </button>
              ))}
            </div>
          </>
        ),
      },
      {
        id: "hover-click-preview",
        targets: ["results-grid"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "4. Hover & Click to Preview",
        body: (
          <>
            Hover over any tile to watch it in the grid, or <b>click a scene</b> to open it in the Preview panel on
            the right.
          </>
        ),
      },
      {
        id: "preview-export",
        targets: ["preview-panel"],
        hideBack: true,
        title: "5. Preview & Export",
        body: (
          <>
            Your clicked scene plays here in the <b>Preview</b> panel. Select one or more clips in the grid, choose an
            export profile and destination below, and click <b>Export Now</b> (or toggle <b>Merge clips</b>).
          </>
        ),
      },
      {
        id: "manage-collections",
        targets: ["searching", "all-databases"],
        title: "6. Manage Collections & Episodes",
        body: (
          <>
            In the left panel, click a collection's <b>checkbox</b> (or double-click it) to include or exclude it from
            search. Expand a collection to see its videos, click the <b>eye icon</b> to hide episodes, or{" "}
            <b>right-click</b> any collection or video to rename, show in file explorer, remove from list, or{" "}
            <b>delete from disk</b>.
          </>
        ),
      },
      {
        id: "match-toolbar",
        targets: ["mode-tabs"],
        title: "7. Match Mode & Toolbar",
        body: (
          <>
            Switch to <b>Match</b> anytime to drop a clip and find visually similar scenes across your collections. You
            can also click <b>←</b> to return to the Scene Scout home screen, or use the gear icon to adjust result
            count and search settings.
          </>
        ),
      },
    ],
    [fillRealSearch]
  );

  const handleIndexChange = useCallback((nextIndex: number) => {
    if (nextIndex >= 4) {
      setInfoOffset(nextIndex - 4);
    }
  }, []);

  return (
    <SpotlightTour
      steps={steps}
      dataAttr="data-scout-tour"
      ariaLabel="Scene Scout walkthrough"
      index={displayStep}
      onIndexChange={handleIndexChange}
      canMeasure={canMeasure}
      disableArrowKeys
      cardWidth={370}
      onFinish={finish}
      labels={{
        finish: "Start using Scene Scout",
      }}
    />
  );
}

export default SceneScoutTour;
