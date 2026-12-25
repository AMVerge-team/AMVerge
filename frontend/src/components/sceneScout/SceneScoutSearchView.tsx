import { useLayoutEffect, useRef } from "react";

import ClipsContainer from "../clipsGrid/ClipsContainer";
import { playHeroFlip } from "../../features/sceneScout/heroTransition";
import { useSceneScoutStore } from "../../stores/sceneScoutStore";
import { ScoutError } from "./ScoutError";
import { ScoutSearchField } from "./ScoutSearchField";

/** the search tab's left pane: search bar over the grid, so the toolbar keeps home's one-row height */
export function SceneScoutSearchView() {
  const storeError = useSceneScoutStore((s) => s.error);
  // arriving from the first-visit layout: slide the bar up from where it sat there
  const fieldRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    playHeroFlip(fieldRef.current);
  }, []);

  return (
    <div className="scene-scout-view">
      <div className="scene-scout-search-row">
        <ScoutSearchField fieldRef={fieldRef} />
      </div>

      {storeError && (
        <div className="scene-scout-view-error">
          <ScoutError message={storeError} />
        </div>
      )}

      <div className="scene-scout-view-grid" data-scout-tour="results-grid">
        <ClipsContainer />
      </div>
    </div>
  );
}
