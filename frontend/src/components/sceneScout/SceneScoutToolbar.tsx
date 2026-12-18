import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FaArrowLeft, FaSyncAlt } from '../icons/animated';

import Tooltip from "../common/Tooltip";
import PreviewAllToggle from "../common/PreviewAllToggle";
import { SelectionCount } from "../clipsGrid/SelectionCount";
import { isScoutDatabaseReady, samePath, useSceneScoutStore } from "../../stores/sceneScoutStore";
import { AddEpisodeButton } from "./AddEpisodeButton";
import { heroFlipPending } from "../../features/sceneScout/heroTransition";
import { ScoutInfoButton } from "./ScoutInfoButton";
import { ScoutModeTabs } from "./ScoutModeTabs";
import { ScoutSettingsButton } from "./ScoutSettingsButton";
import { usePreviewPaneClearance } from "./PanelToggles";

/** the search tab's toolbar (add episode, tabs, search settings), in place of home's import row */
export function SceneScoutToolbar() {
  const { t } = useTranslation("scout");
  const query = useSceneScoutStore((s) => s.query);
  const queryImage = useSceneScoutStore((s) => s.queryImage);
  const runSearch = useSceneScoutStore((s) => s.runSearch);
  const searching = useSceneScoutStore((s) => s.searching);
  const opened = useSceneScoutStore((s) => s.openedDatabase);
  const selectedDatabases = useSceneScoutStore((s) => s.selectedDatabases);
  const databases = useSceneScoutStore((s) => s.databases);
  const displayNames = useSceneScoutStore((s) => s.displayNames);
  const refresh = useSceneScoutStore((s) => s.refresh);
  const showHero = useSceneScoutStore((s) => s.showHero);
  const loading = useSceneScoutStore((s) => s.loading);
  const openQueueModal = useSceneScoutStore((s) => s.openQueueModal);
  const storeError = useSceneScoutStore((s) => s.error);

  // padded so the row ends at the grid's edge instead of running under the preview pane
  const clearOfPreview = usePreviewPaneClearance();

  const openedDb = opened ? databases.find((d) => samePath(d.path, opened)) : null;
  const openedReady = openedDb ? isScoutDatabaseReady(openedDb) : false;
  // same pick as addvideos: the last clicked ready database, else the first searched one
  const addTarget = (openedReady ? opened : null) || selectedDatabases[0] || null;
  const noDatabaseOpen = !addTarget;
  const addTargetName = addTarget
    ? displayNames[addTarget] ?? databases.find((d) => samePath(d.path, addTarget))?.name ?? t("hero.databaseFallback")
    : null;
  const gateHint = t("toolbar.gateHint");

  // the refresh button re-runs the current prompt (text and/or image); nothing typed yet -> refresh the collection list instead
  const hasQuery = query.trim().length > 0 || queryImage !== null;
  const handleRefresh = () => {
    if (hasQuery) void runSearch();
    else void refresh();
  };

  // coming from the first-visit layout, fade in its hidden controls
  const [revealed] = useState(heroFlipPending);

  return (
    <main className="clips-import grid-toolbar events-toolbar-shell scene-scout-toolbar-shell" style={clearOfPreview}>
      <div className="events-toolbar-rows">
        <div className="import-buttons-container events-toolbar-row">
          <Tooltip content="Back to Scene Scout home">
            <button
              type="button"
              className="import-button refresh-button"
              onClick={showHero}
              aria-label="Back to Scene Scout home"
            >
              <FaArrowLeft aria-hidden="true" />
            </button>
          </Tooltip>

          <AddEpisodeButton
            hint={addTargetName ? t("hero.addTo", { name: addTargetName }) : gateHint}
            onClick={() => void openQueueModal(addTarget)}
            disabled={searching || noDatabaseOpen}
          />

          <ScoutModeTabs />
          <ScoutInfoButton />

          <Tooltip content={hasQuery ? t("toolbar.searchAgain") : t("toolbar.refreshDatabases")}>
            <button
              type="button"
              className={`import-button refresh-button scene-scout-refresh-btn${revealed ? " scene-scout-reveal" : ""}`}
              onClick={handleRefresh}
              disabled={hasQuery ? searching : loading}
              aria-label={hasQuery ? t("toolbar.searchAgain") : t("toolbar.refreshDatabases")}
            >
              <FaSyncAlt aria-hidden="true" />
            </button>
          </Tooltip>

          <ScoutSettingsButton rerun={() => void runSearch()} className={revealed ? "scene-scout-reveal" : ""} />

          <PreviewAllToggle />
          <SelectionCount />

          {/* inline, so the row keeps home's height and the preview pane never shifts */}
          {storeError && (
            <Tooltip content={storeError}>
              <p className="events-error scene-scout-toolbar-error">{storeError}</p>
            </Tooltip>
          )}
        </div>
      </div>
    </main>
  );
}

export default SceneScoutToolbar;
