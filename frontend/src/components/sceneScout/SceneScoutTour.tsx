import { useCallback, useEffect, useMemo, useState } from "react";

import { useUIStateStore } from "../../stores/UIStore";
import { useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useAppStateStore } from "../../stores/appStore";
import { TUTORIAL_CLIPS } from "../../features/sceneScout/tutorialDemo";
import { hitToClipItem } from "../../features/sceneScout/hitToClip";
import { SpotlightTour, type TourStep } from "../common/SpotlightTour";

/** interactive in-ui walkthrough: centered welcome card, then hands-on core loop + spotlighted feature tour */
export function SceneScoutTour() {
  const setTourSeen = useUIStateStore((s) => s.setTourSeen);
  const setSidebarEnabled = useUIStateStore((s) => s.setSidebarEnabled);
  const setPreviewCollapsed = useUIStateStore((s) => s.setPreviewCollapsed);

  const tutorialStep = useSceneScoutStore((s) => s.tutorialStep);
  const startTutorial = useSceneScoutStore((s) => s.startTutorial);
  const endTutorial = useSceneScoutStore((s) => s.endTutorial);
  const setQuery = useSceneScoutStore((s) => s.setQuery);
  const showHero = useSceneScoutStore((s) => s.showHero);
  const tutorialCreateCollection = useSceneScoutStore((s) => s.tutorialCreateCollection);
  const tutorialAddSampleVideos = useSceneScoutStore((s) => s.tutorialAddSampleVideos);
  const runSearch = useSceneScoutStore((s) => s.runSearch);
  const setFocusedClip = useAppStateStore((s) => s.setFocusedClip);
  const setFocusedClipId = useAppStateStore((s) => s.setFocusedClipId);

  const focusedClipId = useAppStateStore((s) => s.focusedClipId);

  // post-preview info steps: 0 = collection settings, 1 = manage collections, 2 = reference image search, 3 = match & toolbar
  const [infoOffset, setInfoOffset] = useState(0);
  // the tour opens on a centered welcome card (like getting started); the spotlight steps follow
  const [introDone, setIntroDone] = useState(false);

  const step = tutorialStep ?? 0;
  const previewDone = step === 3 && focusedClipId !== null;
  const displayStep = introDone ? 1 + (previewDone ? 4 + infoOffset : step) : 0;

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
        id: "welcome",
        targets: [],
        title: "Welcome to Scene Scout",
        body: (
          <>
            <p style={{ margin: 0 }}>
              <b>Scene Scout</b> finds the exact scene you're thinking of. Add episodes into a collection, and search for whatever you want
              inside of it. For example, if you search up "Wide shot", you'll get all the wide shots in the collection.
            </p>
            <p style={{ margin: "8px 0 0" }}>
              <b>Match mode</b> works the other way: drop in a clip and find visually similar scenes across your
              library. Everything runs 100% locally; your videos never leave your computer.
            </p>
            <p style={{ margin: "8px 0 0", fontSize: 12, opacity: 0.85 }}>
              This quick walkthrough uses bundled sample clips in a sandbox, so you can try everything without
              touching your real collections.
            </p>
          </>
        ),
      },
      {
        id: "create-collection",
        targets: ["create-modal", "hero-create-btn", "db-empty", "db-actions"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "1. Create a Collection",
        // Next performs the action so the user still sees the result
        onNext: () => tutorialCreateCollection("Demo Anime"),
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
        title: "2. Add Videos & Queue",
        onNext: () => tutorialAddSampleVideos(),
        body: (
          <>
            <p style={{ margin: 0 }}>
              Click <b>Add to Collection Queue</b> to open the queue. Use <b>+ Add Content</b> (or the center
              buttons when it's empty) to add videos, folders, or the sample clips under <b>Library</b>, then click{" "}
              <b>Start Queue</b>.
            </p>
            <p style={{ margin: "8px 0 0", fontSize: 12, opacity: 0.85 }}>
              You can also <b>drag and drop</b> videos or folders onto Scene Scout, a collection in the sidebar, or the
              queue window. For local files, choose <b>AI Scene Detection</b> (accurate cuts),{" "}
              <b>Keyframe Detection</b> (fast), or <b>Skip detection</b> (one scene per file).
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
        onNext: () => {
          fillRealSearch("sword fight");
          void runSearch();
        },
        body: (
          <>
            <p style={{ margin: 0 }}>
              Describe what happens in the scene in the highlighted search bar and press <b>Enter</b> (or click a
              suggestion to fill it):
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
              {TUTORIAL_CLIPS.filter((clip) => clip.id !== "crying-rain").map((clip) => (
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
        onNext: () => {
          const first = useSceneScoutStore.getState().results[0];
          if (first) {
            const item = hitToClipItem(first, 0);
            setFocusedClip(item.src);
            setFocusedClipId(item.id);
          }
        },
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
        id: "collection-settings",
        targets: ["settings-btn"],
        title: "6. Collection Settings",
        body: (
          <>
            <p style={{ margin: 0 }}>
              Click the <b>gear icon</b> next to the search bar to see what you can adjust. Result count, hiding
              duplicate scenes, and <b>Cut episodes into Library</b>, which adds every episode you import to the Library
              as well, so they play as pre-cut clips.
            </p>
          </>
        ),
      },
      {
        id: "manage-collections",
        targets: ["searching", "all-databases"],
        title: "7. Manage Collections & Episodes",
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
        id: "search-reference-image",
        targets: ["search-image-btn"],
        interactive: true,
        hideNext: true,
        hideBack: true,
        title: "8. Search by Reference Image",
        // no bundled image to search with, so Next just moves on
        onNext: () => setInfoOffset((o) => o + 1),
        body: (
          <>
            <p style={{ margin: 0 }}>
              Click the <b>image icon</b> and search with any <b>PNG</b> or <b>JPG</b> (a screenshot or a frame from another
              episode works great). Scene Scout matches your collections by what the image looks like, so try it with
              anything you have on hand.
            </p>
            <p style={{ margin: "8px 0 0", fontSize: 12, opacity: 0.85 }}>
              Leave the text box empty to match the image on its own, or add a description and use the{" "}
              <b>Image + Text</b> slider to balance both.
            </p>
          </>
        ),
      },
      {
        id: "match-toolbar",
        targets: ["mode-tabs"],
        title: "9. Match Mode & Toolbar",
        body: (
          <>
            Switch to <b>Match</b> anytime to drop a clip and find visually similar scenes across your collections. You
            can also click <b>←</b> to return to the Scene Scout home screen, or use the gear icon to adjust result
            count and search settings.
          </>
        ),
      },
      {
        id: "wrap-up",
        targets: [],
        title: "Scene Scout Walkthrough Finished!",
        body: (
          <>
            <p style={{ margin: 0 }}>
              You're back on the home screen. Click <b>Show walkthrough</b> in the How to Use panel anytime to run this
              tour again.
            </p>
          </>
        ),
      },
    ],
    [fillRealSearch]
  );

  const handleIndexChange = useCallback(
    (nextIndex: number) => {
      if (nextIndex === 0) {
        setIntroDone(false);
        return;
      }
      setIntroDone(true);
      // spotlight steps sit one behind the welcome card
      if (nextIndex >= 5) {
        setInfoOffset(nextIndex - 5);
      }
      // the last step is the centered wrap-up card: send them home so they see Show walkthrough
      if (nextIndex === steps.length - 1) {
        setQuery("");
        showHero();
      }
    },
    [setQuery, showHero, steps.length]
  );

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
