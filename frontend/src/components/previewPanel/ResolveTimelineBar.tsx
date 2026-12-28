import React from "react";
import { useTranslation } from "react-i18next";
import { SiDavinciresolve, FaTimes } from "../icons/animated";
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
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<FeedbackState | null>(null);
  const clearTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current);
      }
    };
  }, []);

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

    const activePage = useUIStateStore.getState().activePage;
    const { clips, selectedClips, selectedClipsByEpisode } = useAppStateStore.getState();
    const { episodes, openedEpisodeId: openedEpisodeIdAtStart } =
      useEpisodePanelRuntimeStore.getState();
    const { scenepacks, openedScenepackId } = useScenepacksStore.getState();
    const openedScenepack = openedScenepackId
      ? scenepacks.find((sp) => sp.id === openedScenepackId) ?? null
      : null;

    const { clips: pickedClips, defaultCompoundName } = collectSelectedResolveClips({
      activePage,
      clips,
      selectedClips,
      episodes,
      selectedClipsByEpisode,
      openedScenepack,
    });
    const specs = pickedClips.flatMap(clipResolveSpecs);
    if (specs.length === 0) return;

    const sentClipIds = new Set(pickedClips.map((c) => c.id));
    const sentByEpisode = new Map<string, Set<string>>();
    if (activePage === "home") {
      for (const ep of episodes) {
        const ids = selectedClipsByEpisode[ep.id];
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
    setFeedback(null);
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
        if (compoundFailed) {
          setFeedback({
            kind: "warning",
            text: t("export.resolvePartialCompoundFallback", {
              placed: result.placedCount,
              requested: result.requestedCount,
              timeline,
            }),
          });
        } else if (result.compoundCreated) {
          setFeedback({
            kind: "warning",
            text: t("export.resolvePartialCompound", {
              placed: result.placedCount,
              requested: result.requestedCount,
              timeline,
              compound: result.compoundName || defaultCompoundName,
            }),
          });
        } else {
          setFeedback({
            kind: "warning",
            text: t("export.resolvePartial", {
              placed: result.placedCount,
              requested: result.requestedCount,
              timeline,
            }),
          });
        }
      } else if (compoundFailed || result.warning) {
        setFeedback({
          kind: "warning",
          text: t("export.resolveCompoundFallback", {
            count: result.placedCount,
            timeline,
          }),
        });
      } else if (result.compoundCreated) {
        const compound = result.compoundName || defaultCompoundName;
        setFeedback({
          kind: "success",
          text: t(
            result.timelineCreated
              ? "export.resolveAddedCompoundCreated"
              : "export.resolveAddedCompound",
            { count: result.placedCount, timeline, compound }
          ),
        });
        scheduleFeedbackClear(SUCCESS_FEEDBACK_MS);
      } else {
        setFeedback({
          kind: "success",
          text: t(
            result.timelineCreated ? "export.resolveAddedCreated" : "export.resolveAdded",
            { count: result.placedCount, timeline }
          ),
        });
        scheduleFeedbackClear(SUCCESS_FEEDBACK_MS);
      }

      // Only clear selection when every requested clip landed on the timeline,
      // the user is still on the originating page, and only remove the sent IDs.
      if (!isPartial && useUIStateStore.getState().activePage === activePage) {
        if (activePage === "home" && sentByEpisode.size > 0) {
          for (const [epId, sentIds] of sentByEpisode) {
            const store = useAppStateStore.getState();
            const currentIds = store.selectedClipsByEpisode[epId];
            if (!currentIds || currentIds.length === 0) continue;
            const remaining = currentIds.filter((id) => !sentIds.has(id));
            if (remaining.length !== currentIds.length) {
              store.setEpisodeSelection(epId, remaining);
            }
          }
        } else if (
          (activePage !== "home" ||
            useEpisodePanelRuntimeStore.getState().openedEpisodeId === openedEpisodeIdAtStart) &&
          (activePage !== "scenepacks" ||
            useScenepacksStore.getState().openedScenepackId === openedScenepackId)
        ) {
          const store = useAppStateStore.getState();
          const remaining = new Set<string>();
          for (const id of store.selectedClips) {
            if (!sentClipIds.has(id)) remaining.add(id);
          }
          if (remaining.size !== store.selectedClips.size) {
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
  }, [busy, davinciCompoundClip, hasSelectedClips, scheduleFeedbackClear, t]);

  const buttonLabel = busy
    ? t("export.resolveAdding")
    : selectedCount > 0
      ? t("export.resolveAddCount", { count: selectedCount })
      : t("export.resolveAdd");

  return (
    <div className="resolve-timeline-bar">
      <div className="resolve-timeline-row">
        <Tooltip
          content={hasSelectedClips ? t("export.resolveAddHint") : t("export.resolveSelectAtLeastOne")}
        >
          <span className="tooltip-anchor resolve-timeline-btn-wrap">
            <button
              type="button"
              className="resolve-timeline-btn"
              disabled={!hasSelectedClips || busy}
              onClick={() => void handleAddToTimeline()}
            >
              <SiDavinciresolve className="resolve-timeline-icon" aria-hidden="true" />
              <span className="resolve-timeline-label">{buttonLabel}</span>
            </button>
          </span>
        </Tooltip>

        <Tooltip content={t("export.resolveCompoundHint")}>
          <div className="resolve-compound-control">
            <span
              className="resolve-compound-label"
              onClick={() => {
                if (!busy) setDavinciCompoundClip(!davinciCompoundClip);
              }}
            >
              {t("export.resolveCompound")}
            </span>
            <button
              type="button"
              className="export-merge-switch resolve-compound-switch"
              role="switch"
              aria-label={t("export.resolveCompound")}
              aria-checked={davinciCompoundClip}
              disabled={busy}
              onClick={() => setDavinciCompoundClip(!davinciCompoundClip)}
            />
          </div>
        </Tooltip>
      </div>

      {feedback && (
        <div
          className={`resolve-timeline-feedback is-${feedback.kind}`}
          role={feedback.kind === "error" ? "alert" : "status"}
          aria-live={feedback.kind === "error" ? "assertive" : "polite"}
        >
          <span className="resolve-timeline-feedback-text">{feedback.text}</span>
          <button
            type="button"
            className="resolve-timeline-feedback-dismiss"
            aria-label={t("export.resolveDismiss")}
            onClick={() => setFeedback(null)}
          >
            <FaTimes aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
