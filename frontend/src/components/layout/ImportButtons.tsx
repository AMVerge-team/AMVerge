import { AiSceneDetectionIcon, KeyframeDetectionIcon, NoDetectionIcon } from "../icons/chrome/ChromeIcons";
import { nextDetectionMethod } from "../../features/import/detectionCycle";
import { useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { FaSyncAlt, SkipIntroIcon } from '../icons/animated';
import Tooltip from "../common/Tooltip";
import InfoButton from "../common/InfoButton";
import PreviewAllToggle from "../common/PreviewAllToggle";
import { SelectionCount } from "../clipsGrid/SelectionCount";
import { useAppStateStore } from "../../stores/appStore";
import { clipSkipKind, useSkipFilterStore } from "../../features/clips/skipRanges";
import { useUIStateStore } from "../../stores/UIStore";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { isPackInstalled } from "../../features/aiDeps/packs";
import { openEpisodeById } from "../../hooks/useEpisodePanelState";
import useImportExport from "../../hooks/useImportExport";

export default function ImportButtons({ showImportControls = true }: { showImportControls?: boolean }) {
  const { t } = useTranslation(["jobs", "preview", "gettingStarted"]);
  const modKey = useMemo(
    () => (typeof navigator !== "undefined" && /mac/i.test(navigator.userAgent) ? "Cmd" : "Ctrl"),
    []
  );
  const setGettingStartedSeen = useUIStateStore((s) => s.setGettingStartedSeen);
  const setTourSeen = useUIStateStore((s) => s.setTourSeen);
  const hasSelection = useAppStateStore((s: any) => s.selectedClips.size > 0);
  const loading = useAppStateStore((s: any) => s.loading);
  const bgProgress = useAppStateStore((s: any) => s.bgProgress);
  const bgImportProgress = useAppStateStore((s: any) => s.bgImportProgress);
  const previewCollapsed = useUIStateStore((s: any) => s.previewCollapsed);
  const previewSplitPct = useUIStateStore((s: any) => s.previewSplitPct);
  const openedEpisodeId = useEpisodePanelRuntimeStore((s) => s.openedEpisodeId);
  const sceneDetectionMethod = useGeneralSettingsStore((s) => s.sceneDetectionMethod);
  const setSceneDetectionMethod = useGeneralSettingsStore((s) => s.setSceneDetectionMethod);
  const aiStatus = useAiDepsStore((s) => s.status);
  const mlInstalled = isPackInstalled(aiStatus, "ml");
  const isAiActive = sceneDetectionMethod === "transnetv2_gpu";
  const isNoneActive = sceneDetectionMethod === "none";
  const { onImportClick } = useImportExport();

  // keyframe, then AI, then no detection, then keyframe again
  const handleToggleDetection = async () => {
    const step = nextDetectionMethod(sceneDetectionMethod, !aiStatus || mlInstalled);
    if (step === "install_ai") {
      const installed = await useAiDepsStore.getState().ensurePack("ml");
      // declining the install skips AI, so the button can still reach no detection
      if (!installed) {
        setSceneDetectionMethod("none");
        return;
      }
    }
    if (step === "install_ai" || step === "transnetv2_gpu") {
      useGeneralSettingsStore.setState({ aiSceneDetectionEnabled: true });
      setSceneDetectionMethod("transnetv2_gpu");
      return;
    }
    setSceneDetectionMethod(step);
  };

  // drives the one-shot spin animation on the refresh icon
  const [refreshSpinning, setRefreshSpinning] = useState(false);

  const importBusy = loading || Boolean(bgProgress) || Boolean(bgImportProgress);

  // re-opens the current episode with the same reset as switching away and back
  const handleRefreshEpisode = () => {
    if (!openedEpisodeId || importBusy) return;
    setRefreshSpinning(true);
    openEpisodeById(openedEpisodeId);
  };

  const hideSkipRanges = useSkipFilterStore((s) => s.hideSkipRanges);
  const toggleHideSkipRanges = useSkipFilterStore((s) => s.toggleHideSkipRanges);
  const allClips = useAppStateStore((s) => s.clips);
  const openedSkipRanges = useEpisodePanelRuntimeStore((s) =>
    s.openedEpisodeId ? s.episodes.find((ep) => ep.id === s.openedEpisodeId)?.skipRanges : undefined
  );
  const skipClipCount =
    showImportControls && openedSkipRanges && openedSkipRanges.length > 0
      ? allClips.filter((c) => clipSkipKind(c, openedSkipRanges) !== null).length
      : 0;

  return (
      <main
        className="clips-import grid-toolbar"
        style={
          previewCollapsed
            ? undefined
            : { paddingRight: `calc(max(280px, ${100 - previewSplitPct}%) + 10px)` }
        }
      >
        <div className="import-buttons-container home-toolbar-buttons">
          {showImportControls && (
            <>
            {/* stays enabled while something runs: importing then asks whether to stop it */}
            <Tooltip content={t("importButtons.importEpisode")}>
              <span className="tooltip-anchor">
                <button onClick={onImportClick}
                        className="import-button icon-action-button import-text-button"
                        id="file-button"
                >
                  {t("importButtons.import")}
                </button>
              </span>
            </Tooltip>
            <Tooltip
              content={
                isNoneActive
                  ? t("importButtons.noDetectionActive")
                  : isAiActive
                    ? "Using AI Scene Detection (exact shot cuts). Click to switch to No Detection."
                    : "Using Keyframe Detection (instant, no GPU needed). Click to switch to AI Scene Detection."
              }
            >
              <button
                type="button"
                className={`import-button panel-toggle-button${isAiActive || isNoneActive ? " active" : ""}`}
                onClick={() => void handleToggleDetection()}
                aria-label={
                  isNoneActive
                    ? t("importButtons.noDetectionActive")
                    : isAiActive
                      ? "AI Scene Detection active. Switch to No Detection"
                      : "Keyframe Detection active. Switch to AI Scene Detection"
                }
                aria-pressed={isAiActive || isNoneActive}
              >
                {isNoneActive ? <NoDetectionIcon /> : isAiActive ? <AiSceneDetectionIcon filled /> : <KeyframeDetectionIcon />}
              </button>
            </Tooltip>
            </>
          )}

          <PreviewAllToggle />

          {showImportControls ? (
            <>
            {/* wrapper span: a disabled button fires no pointer events of its
                own, so the tooltip listens on the element around it */}
            {skipClipCount > 0 && (
              <Tooltip
                content={
                  hideSkipRanges
                    ? `Show ${skipClipCount} detected OP/ED clips from MKV chapters`
                    : `Hide ${skipClipCount} detected OP/ED clips`
                }
              >
                <span className="tooltip-anchor">
                  <button
                    type="button"
                    className={`import-button panel-toggle-button${hideSkipRanges ? " active" : ""}`}
                    onClick={toggleHideSkipRanges}
                    aria-label={
                      hideSkipRanges
                        ? `Show ${skipClipCount} hidden OP/ED clips`
                        : `Hide ${skipClipCount} OP/ED clips`
                    }
                    aria-pressed={hideSkipRanges}
                  >
                    <SkipIntroIcon />
                  </button>
                </span>
              </Tooltip>
            )}
            <Tooltip content={t("importButtons.refreshEpisode")}>
              <span className="tooltip-anchor">
                <button
                  onClick={handleRefreshEpisode}
                  className="import-button refresh-button"
                  disabled={importBusy || !openedEpisodeId}
                  aria-label={t("importButtons.refreshEpisode")}
                >
                  <FaSyncAlt
                    className={refreshSpinning ? "refresh-icon spinning" : "refresh-icon"}
                    onAnimationEnd={() => setRefreshSpinning(false)}
                  />
                </button>
              </span>
            </Tooltip>
            <InfoButton
              title={t("preview:howToUse.titles.library")}
              variant="toolbar"
              icon="question"
              dataGettingStarted="how-to-use"
              modalClassName="how-to-use-modal"
            >
              <p>
                Library is where you import anime episodes, browse through every detected clip, preview scenes, and
                export the clips you want for your edit.
              </p>
              <ul className="steps-list">
                {["select", "library.focus", "library.profile", "library.start"].map((step) => (
                  <li key={step}>
                    <span className="step-text">
                      <Trans
                        t={t}
                        ns="preview"
                        i18nKey={`howToUse.steps.${step}`}
                        values={{ mod: modKey }}
                        components={{ b: <b /> }}
                      />
                    </span>
                  </li>
                ))}
              </ul>
              <div style={{ marginTop: 12, display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="event-host-btn"
                  style={{ fontSize: 12, padding: "7px 14px" }}
                  onClick={() => {
                    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
                    window.setTimeout(() => setGettingStartedSeen(false), 0);
                  }}
                >
                  {t("gettingStarted:ariaLabel")}
                </button>
              </div>
            </InfoButton>
            </>
          ) : (
            <InfoButton
              title={t("preview:howToUse.titles.scenepacks")}
              variant="toolbar"
              icon="question"
              modalClassName="how-to-use-modal"
            >
              <p>
                Scene Packs lets you organize your favorite clips from different episodes into reusable packs so you can
                browse, preview, and export them together anytime.
              </p>
              <ul className="steps-list">
                {["scenepacks.create", "scenepacks.add", "scenepacks.open", "select", "exportNow"].map((step) => (
                  <li key={step}>
                    <span className="step-text">
                      <Trans
                        t={t}
                        ns="preview"
                        i18nKey={`howToUse.steps.${step}`}
                        values={{ mod: modKey }}
                        components={{ b: <b /> }}
                      />
                    </span>
                  </li>
                ))}
              </ul>
              <div style={{ marginTop: 12, display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="event-host-btn"
                  style={{ fontSize: 12, padding: "7px 14px" }}
                  onClick={() => {
                    // close this modal first; the tour only mounts once overlays are gone
                    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
                    window.setTimeout(() => setTourSeen("scenepacks", false), 0);
                  }}
                >
                  {t("preview:howToUse.showTour")}
                </button>
              </div>
            </InfoButton>
          )}
        </div>
        <div className="grid-checkboxes">
          {hasSelection ? <SelectionCount /> : null}
        </div>
      </main>
  )
}
