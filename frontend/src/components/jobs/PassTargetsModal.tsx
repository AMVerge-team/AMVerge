import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";

import { useEscapeToClose } from "../common/useEscapeToClose";
import Dropdown from "../common/Dropdown";
import {
  usePassTargetsStore,
  type PassClipPicks,
  type PassTargetKind,
  type PassTargetsResult,
} from "../../features/export/passTargets";
import {
  DEPTH_COLORMAP_OPTIONS,
  getDepthEncoderOptions,
  getUpscaleModelOptions,
  getUpscaleQualityOptions,
  type DepthColormap,
  type DepthEncoder,
  type UpscaleModel,
  type UpscaleQuality,
} from "../../features/export/postPasses";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { imageThumbnail, mediaSrc } from "../../utils/mediaSrc";
import { usePreviewTranscode, type PreviewTranscode } from "../../features/preview/usePreviewTranscode";
import type { ClipItem } from "../../types/domain";

function answerPassTargets(result: PassTargetsResult | null) {
  const req = usePassTargetsStore.getState().request;
  if (!req) return;
  usePassTargetsStore.setState({ request: null });
  req.resolve(result);
}

/** a file the webview can play for the hover: the cut clip (proxied when undecodable), else a short cut of its source range */
function resolvePreview(clip: ClipItem, { needed, preset }: PreviewTranscode): Promise<string> | null {
  const cut = clip.clipPath ?? clip.mergedSrcs?.[0];
  if (cut) {
    return needed
      ? invoke<string>("ensure_preview_proxy", {
          clipPath: cut,
          transcodeVideo: true,
          previewHeight: preset.height,
          previewCrf: preset.crf,
        })
      : Promise.resolve(cut);
  }
  const source = clip.originalPath ?? clip.src;
  const { startSec, endSec } = clip;
  if (!source || !Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec! <= startSec!) return null;
  return invoke<string>("ensure_scene_range_preview", {
    videoPath: source,
    startSec,
    endSec,
    previewHeight: preset.height,
    previewCrf: preset.crf,
  });
}

/** asks which of the selected clips get each post-export pass (see passTargets.ts) */
export default function PassTargetsModal() {
  const request = usePassTargetsStore((s) => s.request);
  if (!request) return null;
  return <PassTargetsDialog key={request.clips.map((c) => c.id).join("|")} />;
}

function PassTargetsDialog() {
  const { t } = useTranslation("jobs");
  const { t: tExport } = useTranslation("settingsExport");
  const request = usePassTargetsStore((s) => s.request)!;
  const { clips, kinds, mergeEnabled } = request;
  const passes = useGeneralSettingsStore((s) => s.postExportPasses);
  const updatePass = useGeneralSettingsStore((s) => s.updatePostExportPasses);

  const [picks, setPicks] = useState<PassClipPicks>(() => {
    const initialPasses = useGeneralSettingsStore.getState().postExportPasses;
    const anyStored = kinds.some((k) => initialPasses[k].enabled);
    const initialFor = (kind: PassTargetKind) => {
      if (!kinds.includes(kind)) return new Set<string>();
      // If the user previously picked passes, restore them; otherwise default to all available passes checked
      const shouldSelect = anyStored ? initialPasses[kind].enabled : true;
      return new Set(shouldSelect ? clips.map((c) => c.id) : []);
    };
    return {
      depth: initialFor("depth"),
      upscale: initialFor("upscale"),
    };
  });
  const dialogRef = useRef<HTMLDivElement>(null);
  const transcode = usePreviewTranscode();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const requestedRef = useRef(new Set<string>());
  const cancel = () => answerPassTargets(null);
  useEscapeToClose(cancel, true);

  const depthActive = kinds.includes("depth") && picks.depth.size > 0;
  const upscaleActive = kinds.includes("upscale") && picks.upscale.size > 0;

  const confirm = async () => {
    let nextDepthEnabled = depthActive;
    let nextUpscaleEnabled = upscaleActive;
    const finalPicks: PassClipPicks = {
      depth: new Set(picks.depth),
      upscale: new Set(picks.upscale),
    };

    // Prompt to install missing AI packs on demand (same flow as Tools / Scene Scout / Features)
    if (nextDepthEnabled) {
      const installed = await useAiDepsStore.getState().ensurePack("depth");
      if (installed) {
        useGeneralSettingsStore.setState({ depthPassEnabled: true });
      } else {
        nextDepthEnabled = false;
        finalPicks.depth = new Set();
      }
    }
    if (nextUpscaleEnabled) {
      const installed = await useAiDepsStore.getState().ensurePack("upscale");
      if (installed) {
        useGeneralSettingsStore.setState({ upscalePassEnabled: true });
      } else {
        nextUpscaleEnabled = false;
        finalPicks.upscale = new Set();
      }
    }

    const current = useGeneralSettingsStore.getState().postExportPasses;
    // Remember which passes were enabled for next time without forcing the master switch
    useGeneralSettingsStore.setState((state) => ({
      postExportPasses: {
        depth: { ...state.postExportPasses.depth, enabled: nextDepthEnabled },
        upscale: { ...state.postExportPasses.upscale, enabled: nextUpscaleEnabled },
      },
    }));
    answerPassTargets({
      picks: finalPicks,
      passes: {
        depth: { ...current.depth, enabled: nextDepthEnabled },
        upscale: { ...current.upscale, enabled: nextUpscaleEnabled },
      },
    });
  };

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!hoveredId || requestedRef.current.has(hoveredId)) return;
    const clip = clips.find((c) => c.id === hoveredId);
    const request = clip ? resolvePreview(clip, transcode) : null;
    if (!request) return;
    requestedRef.current.add(hoveredId);
    request
      .then((path) => setPreviews((prev) => ({ ...prev, [hoveredId]: convertFileSrc(path) })))
      // a failed preview just keeps the thumbnail
      .catch((err) => {
        requestedRef.current.delete(hoveredId);
        console.warn("pass picker preview failed", err);
      });
  }, [hoveredId, clips, transcode]);

  const toggle = (kind: PassTargetKind, id: string) =>
    setPicks((prev) => {
      const next = new Set(prev[kind]);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { ...prev, [kind]: next };
    });

  const setAll = (kind: PassTargetKind, on: boolean) =>
    setPicks((prev) => ({ ...prev, [kind]: new Set(on ? clips.map((c) => c.id) : []) }));

  return createPortal(
    <div className="episode-modal-overlay" onMouseDown={cancel}>
      <div
        ref={dialogRef}
        className="episode-modal pass-targets-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("passTargets.title")}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="episode-modal-title">{t("passTargets.title")}</div>
        <div className="episode-modal-message">
          {mergeEnabled
            ? t("passTargets.mergedHint")
            : t("passTargets.separateHint")}
        </div>

        <div className="pass-targets-header">
          {kinds.map((kind) => (
            <div key={kind} className="pass-targets-summary">
              <span className="pass-targets-summary-label">{t(`passLabel.${kind}`)}</span>
              <span className="pass-targets-count">
                {picks[kind].size}/{clips.length}
              </span>
              <button type="button" className="pass-targets-link" onClick={() => setAll(kind, true)}>
                {t("passTargets.all")}
              </button>
              <button type="button" className="pass-targets-link" onClick={() => setAll(kind, false)}>
                {t("passTargets.none")}
              </button>
            </div>
          ))}
        </div>

        {(kinds.includes("depth") || kinds.includes("upscale")) && (
          <div className="pass-targets-options">
            {kinds.includes("depth") && (
              <div className={`pass-targets-option-group${depthActive ? "" : " is-inactive"}`}>
                <span className="pass-targets-option-title">{t("passLabel.depth")}</span>
                <div className="pass-targets-option-fields">
                  <label className="pass-targets-field">
                    <span className="pass-targets-field-label">{tExport("passes.depth.model.label")}</span>
                    <Dropdown
                      className="pass-targets-dropdown"
                      options={getDepthEncoderOptions()}
                      value={passes.depth.encoder}
                      onChange={(encoder) => updatePass("depth", { encoder: encoder as DepthEncoder })}
                      disabled={!depthActive}
                    />
                  </label>
                  <label className="pass-targets-field">
                    <span className="pass-targets-field-label">{tExport("passes.depth.colormap.label")}</span>
                    <Dropdown
                      className="pass-targets-dropdown"
                      options={DEPTH_COLORMAP_OPTIONS}
                      value={passes.depth.colormap}
                      onChange={(colormap) => updatePass("depth", { colormap: colormap as DepthColormap })}
                      disabled={!depthActive || passes.depth.grayscale}
                    />
                  </label>
                  <label className="pass-targets-checkbox">
                    <input
                      type="checkbox"
                      checked={passes.depth.grayscale}
                      disabled={!depthActive}
                      onChange={(e) => updatePass("depth", { grayscale: e.target.checked })}
                    />
                    <span>{tExport("passes.depth.grayscale.label")}</span>
                  </label>
                </div>
              </div>
            )}

            {kinds.includes("upscale") && (
              <div className={`pass-targets-option-group${upscaleActive ? "" : " is-inactive"}`}>
                <span className="pass-targets-option-title">{t("passLabel.upscale")}</span>
                <div className="pass-targets-option-fields">
                  <label className="pass-targets-field">
                    <span className="pass-targets-field-label">{tExport("passes.upscale.model.label")}</span>
                    <Dropdown
                      className="pass-targets-dropdown"
                      options={getUpscaleModelOptions()}
                      value={passes.upscale.model}
                      onChange={(model) => updatePass("upscale", { model: model as UpscaleModel })}
                      disabled={!upscaleActive}
                    />
                  </label>
                  <label className="pass-targets-field">
                    <span className="pass-targets-field-label">{tExport("passes.upscale.quality.label")}</span>
                    <Dropdown
                      className="pass-targets-dropdown"
                      options={getUpscaleQualityOptions()}
                      value={passes.upscale.quality}
                      onChange={(quality) => updatePass("upscale", { quality: quality as UpscaleQuality })}
                      disabled={!upscaleActive}
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="pass-targets-grid">
          {clips.map((clip, index) => {
            const thumb = imageThumbnail(clip.thumbnail);
            const picked = kinds.some((kind) => picks[kind].has(clip.id));
            return (
              <div
                key={clip.id}
                className={`pass-targets-tile${picked ? " picked" : ""}`}
                onMouseEnter={() => setHoveredId(clip.id)}
                onMouseLeave={() => setHoveredId((id) => (id === clip.id ? null : id))}
              >
                <button
                  type="button"
                  className="pass-targets-thumb"
                  onClick={kinds.length === 1 ? () => toggle(kinds[0], clip.id) : undefined}
                  tabIndex={kinds.length === 1 ? 0 : -1}
                  title={clip.originalName}
                >
                  {thumb ? <img src={mediaSrc(thumb)} alt="" draggable={false} /> : null}
                  {hoveredId === clip.id && previews[clip.id] ? (
                    <video src={previews[clip.id]} autoPlay muted loop playsInline />
                  ) : null}
                  <span className="pass-targets-index">{index + 1}</span>
                </button>
                <div className={`pass-targets-toggles${kinds.length > 1 ? " stacked" : ""}`}>
                  {kinds.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className={`pass-targets-toggle ${kind}${picks[kind].has(clip.id) ? " on" : ""}`}
                      aria-pressed={picks[kind].has(clip.id)}
                      onClick={() => toggle(kind, clip.id)}
                    >
                      {picks[kind].has(clip.id)
                        ? t(`passTargets.enabled.${kind}`)
                        : t("passTargets.disabled")}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="episode-modal-actions">
          <button type="button" className="episode-modal-btn" onClick={cancel}>
            {t("common:cancel")}
          </button>
          <button
            type="button"
            className="episode-modal-btn primary"
            onClick={() => void confirm()}
          >
            {t("passTargets.export")}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
