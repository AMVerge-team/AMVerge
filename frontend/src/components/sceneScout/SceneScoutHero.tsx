import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { open as openUrl } from "@tauri-apps/plugin-shell";
import { FaPlus, QueueAddIcon } from '../icons/animated';

import { isScoutDatabaseReady, samePath, useSceneScoutStore } from "../../stores/sceneScoutStore";
import { useUIStateStore } from "../../stores/UIStore";
import { setHeroFlip } from "../../features/sceneScout/heroTransition";
import { ScoutSearchField } from "./ScoutSearchField";
import { ScoutInfoButton } from "./ScoutInfoButton";
import { useCreateScoutDatabase } from "./useCreateScoutDatabase";
import { SceneScoutLogo } from "./SceneScoutLogo";
import { ScoutModeTabs } from "./ScoutModeTabs";
import { AddEpisodeButton } from "./AddEpisodeButton";
import { ScoutError } from "./ScoutError";
import { FlowHeroClip } from "./flow/FlowHeroClip";

const MIWO_URL = "https://4miwo.carrd.co/";
const SONICFREAK_URL = "https://www.youtube.com/@sonicfreak1111";

/** the centered layout scene scout opens with each session, until the first search slides the bar up */
export function SceneScoutHero() {
  const { t } = useTranslation("scout");
  const databases = useSceneScoutStore((s) => s.databases);
  const loading = useSceneScoutStore((s) => s.loading);
  const selectedDatabases = useSceneScoutStore((s) => s.selectedDatabases);
  const displayNames = useSceneScoutStore((s) => s.displayNames);
  const searching = useSceneScoutStore((s) => s.searching);
  const storeError = useSceneScoutStore((s) => s.error);
  const addToSearch = useSceneScoutStore((s) => s.addToSearch);
  const openedDatabase = useSceneScoutStore((s) => s.openedDatabase);
  const setActiveDatabase = useSceneScoutStore((s) => s.setActiveDatabase);
  const highlighted = useSceneScoutStore((s) => s.highlightedDatabases);
  const setHighlighted = useSceneScoutStore((s) => s.setHighlightedDatabases);
  const dismissHero = useSceneScoutStore((s) => s.dismissHero);
  const runSearch = useSceneScoutStore((s) => s.runSearch);
  const loadDatabases = useSceneScoutStore((s) => s.loadDatabases);
  const setTourSeen = useUIStateStore((s) => s.setSceneScoutTourSeen);
  // the centre holds the search bar on the search tab and the clip player on the flow tab
  const mode = useSceneScoutStore((s) => s.mode);

  // the list lives here too, so it fills even with the sidebar collapsed
  useEffect(() => {
    void loadDatabases();
  }, [loadDatabases]);

  const fieldRef = useRef<HTMLDivElement>(null);
  const openQueueModal = useSceneScoutStore((s) => s.openQueueModal);
  const queueRunState = useSceneScoutStore((s) => s.queueRunState);
  // a database made here is the one they want to fill and search next
  const { startCreate, modal: createModal, error: createError } = useCreateScoutDatabase((path) => {
    addToSearch([path]);
    setActiveDatabase(path);
    setHighlighted([path]);
  });

  const inSearch = (path: string) => selectedDatabases.some((p) => samePath(p, path));
  const labelFor = (path: string, fallback: string) => displayNames[path] ?? fallback;

  // prefer the highlighted collection, falling back to opened/selected/first ready collection
  const readyDatabases = databases.filter(isScoutDatabaseReady);
  const highlightedReady = highlighted.length > 0 && readyDatabases.some((d) => samePath(d.path, highlighted[0]));
  const openedReady = Boolean(openedDatabase && readyDatabases.some((d) => samePath(d.path, openedDatabase)));
  const selectedReady = selectedDatabases.find((p) => readyDatabases.some((d) => samePath(d.path, p))) ?? null;
  const addTarget = highlightedReady
    ? highlighted[0]
    : openedReady
      ? openedDatabase
      : selectedReady ?? readyDatabases[0]?.path ?? null;
  const addTargetName = addTarget
    ? labelFor(addTarget, databases.find((d) => samePath(d.path, addTarget))?.name ?? t("hero.databaseFallback"))
    : null;

  const selectedHaveScenes = databases.some((d) => inSearch(d.path) && d.sceneCount > 0);
  // with nothing selected, searching asks which databases to use
  const blockedHint =
    databases.length === 0
      ? t("hero.blockedNoDatabase")
      : selectedDatabases.length > 0 && !selectedHaveScenes
        ? t("hero.blockedNoScenes")
        : null;

  const startFirstSearch = () => {
    const rect = fieldRef.current?.getBoundingClientRect();
    if (rect) setHeroFlip(rect);
    // the picker opens over the hero; the search it runs dismisses the hero then
    if (selectedDatabases.length > 0) dismissHero();
    void runSearch();
  };

  const onAddEpisodes = () => {
    if (!addTarget) {
      void startCreate();
      return;
    }
    setActiveDatabase(addTarget);
    void openQueueModal(addTarget);
  };

  const anyHaveScenes = databases.some((d) => d.sceneCount > 0);
  const needsFirstCollection = databases.length === 0;
  const needsFirstVideos =
    !needsFirstCollection && !selectedHaveScenes && (!anyHaveScenes || selectedDatabases.length > 0);

  const error = createError || storeError;

  return (
    <div className="scene-scout-hero">
      <div className="scene-scout-hero-inner">
        <div className="scene-scout-hero-logo-wrap">
          <SceneScoutLogo className="scene-scout-hero-logo" />
          <div className="scene-scout-logo-credits">
            <span className="scene-scout-logo-credit">
              Developed by:{" "}
              <button
                type="button"
                className="scene-scout-credit-link"
                onClick={() => void openUrl(SONICFREAK_URL)}
              >
                Mark-Shun/Sonicfreak1111
              </button>
            </span>
            <span className="scene-scout-logo-credit">
              Logo by:{" "}
              <button
                type="button"
                className="scene-scout-credit-link"
                onClick={() => void openUrl(MIWO_URL)}
              >
                Miwo
              </button>
            </span>
          </div>
        </div>
        <p className="events-subtitle" style={{ margin: "-6px 0 10px", textAlign: "center", opacity: 0.7 }}>
          {mode === "flow" ? t("hero.subtitleFlow") : t("hero.subtitleSearch")}
        </p>

        {(needsFirstCollection || needsFirstVideos) && (
          <div className="scene-scout-hero-actions">
            <ScoutInfoButton />
          </div>
        )}

        {needsFirstCollection ? (
          <div className="scene-scout-hero-dbs" data-scout-tour="hero-dbs">
            <div
              className="scene-scout-hero-empty"
              style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "10px 14px" }}
            >
              <strong style={{ fontSize: 14, color: "rgba(255,255,255,0.92)" }}>
                1. Create your first collection
              </strong>
              <span style={{ maxWidth: 420, textAlign: "center", lineHeight: 1.45 }}>
                {loading ? t("hero.loadingDatabases") : t("hero.noDatabases")}
              </span>
              {!loading && (
                <button
                  type="button"
                  data-scout-tour="hero-create-btn"
                  className="event-host-btn"
                  style={{ fontSize: 12, gap: 6, padding: "7px 12px", marginTop: 2 }}
                  onClick={() => void startCreate()}
                >
                  <FaPlus aria-hidden="true" />
                  Create Collection
                </button>
              )}
            </div>
          </div>
        ) : needsFirstVideos ? (
          <>
            <div className="scene-scout-hero-dbs" data-scout-tour="hero-dbs">
              <div
                className="scene-scout-hero-empty"
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "10px 14px" }}
              >
                <strong style={{ fontSize: 14, color: "rgba(255,255,255,0.92)" }}>
                  {addTargetName ? `2. Add videos to ${addTargetName}` : "2. Create a collection, then add videos to it"}
                </strong>
                <span style={{ maxWidth: 440, textAlign: "center", lineHeight: 1.45 }}>
                  {addTarget
                    ? "Drop videos or folders here, or open the queue to add episodes and Library clips."
                    : "Pick a collection in the sidebar, or make a new one first."}
                </span>
                <button
                  type="button"
                  data-scout-tour="hero-add-btn"
                  className="event-host-btn"
                  style={{ fontSize: 12, gap: 6, padding: "7px 12px", marginTop: 2 }}
                  onClick={onAddEpisodes}
                  disabled={searching && queueRunState === "idle"}
                >
                  {addTarget ? (
                    <QueueAddIcon aria-hidden="true" />
                  ) : (
                    <FaPlus aria-hidden="true" />
                  )}
                  {addTarget ? t("addEpisode.label") : t("addEpisode.createLabel")}
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="scene-scout-hero-actions">
              <AddEpisodeButton
                label={addTarget ? undefined : t("addEpisode.createLabel")}
                hint={addTargetName ? t("hero.addTo", { name: addTargetName }) : t("hero.addCreate")}
                onClick={onAddEpisodes}
                disabled={searching}
              />
              <ScoutModeTabs />
              <ScoutInfoButton />
            </div>

            {mode === "flow" ? (
              <FlowHeroClip blockedHint={blockedHint} />
            ) : (
              <div className="scene-scout-hero-search">
                <ScoutSearchField fieldRef={fieldRef} onSubmit={startFirstSearch} blockedHint={blockedHint} showImageLabel />
              </div>
            )}

            <div
              className="scene-scout-hero-dbs"
              data-scout-tour="hero-dbs"
              style={{ maxHeight: 240, padding: "14px 16px", textAlign: "left" }}
            >
              <div className="scene-scout-hero-dbs-head">
                <span style={{ fontSize: 13, letterSpacing: "0.04em", color: "rgba(255,255,255,0.78)" }}>
                  How to use Scene Scout
                </span>
                <button
                  type="button"
                  className="scene-scout-hero-new"
                  onClick={() => setTourSeen(false)}
                >
                  Show walkthrough
                </button>
              </div>
              <div className="scene-scout-hero-guide-body">
                <p style={{ margin: 0 }}>
                  <b style={{ color: "rgba(255,255,255,0.94)" }}>What is a Collection?</b> A Collection is a local{" "}
                  <code>.scoutdb</code> index of your anime episodes or clips. Manage, check, or hide collections in the
                  left sidebar to choose what gets searched.
                </p>
                <ol style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
                  <li>
                    <b style={{ color: "rgba(255,255,255,0.92)" }}>Create or open a collection</b> from the left sidebar.
                  </li>
                  <li>
                    <b style={{ color: "rgba(255,255,255,0.92)" }}>Add content to the queue.</b> Drop videos or folders
                    here, or click <b>Add to Collection Queue</b> to pick files, folders (subfolders included),
                    or Library clips. Your queue saves if you pause or close the app.
                  </li>
                  <li>
                    <b style={{ color: "rgba(255,255,255,0.92)" }}>Search by description</b> (e.g.{" "}
                    <i>"character crying in the rain"</i>) or switch to <b>Match</b> to find visually similar clips
                    from a reference clip.
                  </li>
                  <li>
                    <b style={{ color: "rgba(255,255,255,0.92)" }}>Preview &amp; Export</b> any result from the right
                    panel.
                  </li>
                </ol>
              </div>
            </div>
          </>
        )}

        {error && (
          <ScoutError message={error} className="scene-scout-hero-error" />
        )}

        {(needsFirstCollection || needsFirstVideos) && (
          <button
            type="button"
            className="event-host-btn"
            style={{
              marginTop: -4,
              alignSelf: "center",
              fontSize: 12,
              padding: "7px 14px",
              background: "rgba(255,255,255,0.06)",
              borderColor: "rgba(255,255,255,0.15)",
            }}
            onClick={() => setTourSeen(false)}
          >
            Show walkthrough
          </button>
        )}
      </div>

      {createModal}
    </div>
  );
}

export default SceneScoutHero;
