import React from "react";
import { useTranslation } from "react-i18next";
import { SiDavinciresolve } from "../icons/animated";
import Tooltip from "../common/Tooltip";
import { addClipsToDavinciTimeline } from "../../features/davinci/resolveImport";
import {
  clipResolveSpecs,
  collectSelectedResolveClips,
  findRemoteResolveUrl,
} from "../../features/davinci/resolveSpecs";
import { useAppStateStore } from "../../stores/appStore";
import { useEpisodePanelRuntimeStore } from "../../stores/episodeStore";
import { useScenepacksStore } from "../../stores/scenepackStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { useUIStateStore } from "../../stores/UIStore";
import { logScopedError } from "../../utils/errorHandling";

type FeedbackState = {
  kind: "success" | "warning" | "error";
  text: string;
};

type ResolveTimelineBarProps = {
  hasSelectedClips: boolean;
  selectedCount: number;
};

const SUCCESS_FEEDBACK_MS = 6000;

export function ResolveTimelineBar({ hasSelectedClips, selectedCount }: ResolveTimelineBarProps) {
  const { t } = useTranslation("preview");
  const davinciCompoundClip = useGeneralSettingsStore((s) => s.davinciCompoundClip);
  const setDavinciCompoundClip = useGeneralSettingsStore((s) => s.setDavinciCompoundClip);
  const selectedClips = useAppStateStore((s) => s.selectedClips);
  const selectedClipsByEpisode = useAppStateStore((s) => s.selectedClipsByEpisode);
  const activePage = useUIStateStore((s) => s.activePage);
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<FeedbackState | null>(null);
  const clearTimerRef = React.useRef<number | null>(null);
  const selfClearedRef = React.useRef(false);
  const prevSelectionRef = React.useRef({
    selectedCount,
    selectedClips,
    selectedClipsByEpisode,
    activePage,
  });

  const clearFeedback = React.useCallback(() => {
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    setFeedback(null);
  }, []);

  React.useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current);
      }
    };
  }, []);

  React.useEffect(() => {
    const prev = prevSelectionRef.current;
    const changed =
      prev.selectedCount !== selectedCount ||
      prev.selectedClips !== selectedClips ||
      prev.selectedClipsByEpisode !== selectedClipsByEpisode ||
      prev.activePage !== activePage;
    prevSelectionRef.current = {
      selectedCount,
      selectedClips,
      selectedClipsByEpisode,
      activePage,
    };
    if (!changed) return;
    if (selfClearedRef.current) {
      selfClearedRef.current = false;
      return;
    }
    clearFeedback();
  }, [selectedCount, selectedClips, selectedClipsByEpisode, activePage, clearFeedback]);

  const scheduleFeedbackClear = React.useCallback((ms: number) => {
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
    }
    clearTimerRef.current = window.setTimeout(() => {
      clearTimerRef.current = null;
      setFeedback((cur) => (cur?.kind === "success" ? null : cur));
    }, ms);
  }, []);

  const handleAddToTimeline = React.useCallback(async () => {
    if (!hasSelectedClips || busy) return;

    const currentPage = useUIStateStore.getState().activePage;
    const {
      clips,
      selectedClips: currentSelectedClips,
      selectedClipsByEpisode: currentSelectedByEpisode,
    } = useAppStateStore.getState();
    const { episodes, openedEpisodeId: openedEpisodeIdAtStart } =
      useEpisodePanelRuntimeStore.getState();
    const { scenepacks, openedScenepackId } = useScenepacksStore.getState();
    const openedScenepack = openedScenepackId
      ? scenepacks.find((sp) => sp.id === openedScenepackId) ?? null
      : null;

    const { clips: pickedClips, defaultCompoundName } = collectSelectedResolveClips({
      activePage: currentPage,
      clips,
      selectedClips: currentSelectedClips,
      episodes,
      selectedClipsByEpisode: currentSelectedByEpisode,
      openedScenepack,
    });
    const specs = pickedClips.flatMap(clipResolveSpecs);
    if (specs.length === 0) return;

    const sentClipIds = new Set(pickedClips.map((c) => c.id));
    const sentByEpisode = new Map<string, Set<string>>();
    if (currentPage === "home") {
      for (const ep of episodes) {
        const ids = currentSelectedByEpisode[ep.id];
        if (!ids || ids.length === 0) continue;
        const idSet = new Set(ids);
        const matched = ep.clips.filter((c) => idSet.has(c.id)).map((c) => c.id);
        if (matched.length > 0) {
          sentByEpisode.set(ep.id, new Set(matched));
        }
      }
    }

    if (findRemoteResolveUrl(specs)) {
      setFeedback({ kind: "error", text: t("export.resolveRemoteUnsupported") });
      return;
    }

    setBusy(true);
    clearFeedback();
    try {
      const result = await addClipsToDavinciTimeline({
        clips: specs,
        asCompoundClip: davinciCompoundClip,
        compoundClipName: davinciCompoundClip ? defaultCompoundName : undefined,
      });

      const timeline = result.timelineName || "Timeline";
      const isPartial = result.placedCount < result.requestedCount;
      const compoundFailed = davinciCompoundClip && !result.compoundCreated;

      if (isPartial) {
        setFeedback({
          kind: "warning",
          text: t("export.resolvePartial", {
            placed: result.placedCount,
            count: result.requestedCount,
            timeline,
          }),
        });
      } else if (compoundFailed) {
        setFeedback({
          kind: "warning",
          text: t("export.resolveCompoundFailed", { timeline }),
        });
      } else if (result.warning) {
        setFeedback({ kind: "warning", text: result.warning });
      } else {
        setFeedback({
          kind: "success",
          text: t("export.resolveAdded", {
            count: result.placedCount,
            timeline,
          }),
        });
        scheduleFeedbackClear(SUCCESS_FEEDBACK_MS);
      }

      // Only clear selection when every requested clip landed on the timeline,
      // the user is still on the originating page, and only remove the sent IDs.
      if (!isPartial && useUIStateStore.getState().activePage === currentPage) {
        if (currentPage === "home" && sentByEpisode.size > 0) {
          for (const [epId, sentIds] of sentByEpisode) {
            const store = useAppStateStore.getState();
            const currentIds = store.selectedClipsByEpisode[epId];
            if (!currentIds || currentIds.length === 0) continue;
            const remaining = currentIds.filter((id) => !sentIds.has(id));
            if (remaining.length !== currentIds.length) {
              selfClearedRef.current = true;
              store.setEpisodeSelection(epId, remaining);
            }
          }
        } else if (
          (currentPage !== "home" ||
            useEpisodePanelRuntimeStore.getState().openedEpisodeId === openedEpisodeIdAtStart) &&
          (currentPage !== "scenepacks" ||
            useScenepacksStore.getState().openedScenepackId === openedScenepackId)
        ) {
          const store = useAppStateStore.getState();
          const remaining = new Set<string>();
          for (const id of store.selectedClips) {
            if (!sentClipIds.has(id)) remaining.add(id);
          }
          if (remaining.size !== store.selectedClips.size) {
            selfClearedRef.current = true;
            store.setSelectedClips(remaining);
          }
        }
      }
    } catch (err) {
      logScopedError("ResolveTimelineBar.tsx:add_clips_to_davinci_timeline", err, { level: "warn" });
      const detail =
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : t("export.unknownError");
      setFeedback({ kind: "error", text: detail });
    } finally {
      setBusy(false);
    }
  }, [busy, clearFeedback, davinciCompoundClip, hasSelectedClips, scheduleFeedbackClear, t]);

  const buttonLabel = busy
    ? `${t("export.resolveAdd")}…`
    : selectedCount > 0
      ? `${t("export.resolveAdd")} (${selectedCount})`
      : t("export.resolveAdd");

  return (
    <div className="resolve-timeline-bar">
      <div className="resolve-timeline-row">
        <Tooltip content={t("export.resolveAddHint")}>
          <span className="tooltip-anchor resolve-timeline-btn-wrap">
            <button
              type="button"
              className="resolve-timeline-btn"
              disabled={!hasSelectedClips || busy}
              onClick={() => void handleAddToTimeline()}
            >
              <SiDavinciresolve className="resolve-timeline-icon" aria-hidden="true" />
              <span>{buttonLabel}</span>
            </button>
          </span>
        </Tooltip>

        <Tooltip content={t("export.resolveCompoundHint")}>
          <label className="resolve-compound-control">
            <span className="merge-clips-label">{t("export.resolveCompound")}</span>
            <button
              type="button"
              className="export-merge-switch"
              role="switch"
              aria-checked={davinciCompoundClip}
              disabled={busy}
              onClick={() => setDavinciCompoundClip(!davinciCompoundClip)}
            />
          </label>
        </Tooltip>
      </div>

      {feedback && (
        <div
          className={`resolve-timeline-feedback is-${feedback.kind}`}
          role={feedback.kind === "error" ? "alert" : "status"}
          aria-live={feedback.kind === "error" ? "assertive" : "polite"}
        >
          {feedback.text}
        </div>
      )}
    </div>
  );
}
