import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";

import ModalShell from "../common/ModalShell";
import Dropdown from "../common/Dropdown";
import Tooltip from "../common/Tooltip";
import ToolsViewer from "./ToolsViewer";
import ToolsTour from "./ToolsTour";
import { FaQuestionCircle } from "react-icons/fa";
import {
  FaCheckCircle,
  FaExpand,
  FaFileExport,
  FaFileVideo,
  FaFolderOpen,
  FaLayerGroup,
  FaPlay,
  FaTimes,
} from "../icons/animated";
import { useUIStateStore } from "../../stores/UIStore";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { useAppPersistedStore } from "../../stores/appStore";
import { useToolsStore, type ToolKind } from "../../stores/toolsStore";
import { useToolsRunState } from "../../features/processes/singleProcess";
import { pickFlowClip } from "../../features/sceneScout/pickFlowClip";
import { ensureToolPack, exportTool, isToolPackReady, lastExportDir, runTool, stopTool } from "../../features/tools/runTool";
import {
  DEPTH_COLORMAP_OPTIONS,
  DEPTH_ENCODER_OPTIONS,
  UPSCALE_MODEL_OPTIONS,
  UPSCALE_QUALITY_OPTIONS,
  type DepthColormap,
  type DepthEncoder,
  type UpscaleModel,
  type UpscaleQuality,
} from "../../features/export/postPasses";

const TABS: { kind: ToolKind; labelKey: string; icon: typeof FaExpand; blurbKey: string }[] = [
  {
    kind: "upscale",
    labelKey: "tools.upscale",
    icon: FaExpand,
    blurbKey: "tools.upscaleBlurb",
  },
  {
    kind: "depth",
    labelKey: "tools.depth",
    icon: FaLayerGroup,
    blurbKey: "tools.depthBlurb",
  },
];



/** whether the kind's ai pack is there; dev builds run from the cli checkout, so always yes */
function usePackReady(kind: ToolKind): boolean {
  const status = useAiDepsStore((s) => s.status);
  useEffect(() => {
    if (!useAiDepsStore.getState().status) void useAiDepsStore.getState().refresh();
  }, []);
  return isToolPackReady(kind, status);
}

function ToolsPage() {
  const { t } = useTranslation("scout");
  const source = useToolsStore((s) => s.source);
  const kind = useToolsStore((s) => s.kind);
  const upscale = useToolsStore((s) => s.upscale);
  const depth = useToolsStore((s) => s.depth);
  const status = useToolsStore((s) => s.status);
  const percent = useToolsStore((s) => s.percent);
  const message = useToolsStore((s) => s.message);
  const error = useToolsStore((s) => s.error);
  const outputPath = useToolsStore((s) => s.outputPath);
  const exportedPath = useToolsStore((s) => s.exportedPath);
  const running = useToolsRunState((s) => s.running);
  const dragging = useUIStateStore((s) => s.isDragging);
  const toolsTourSeen = useUIStateStore((s) => Boolean(s.toursSeen.tools));
  const setTourSeen = useUIStateStore((s) => s.setTourSeen);
  // the export button names the folder its save dialog opens in
  useAppPersistedStore((s) => s.exportDir);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // an export error belongs to the result it was about
  useEffect(() => setExportError(null), [outputPath]);

  // the players get exactly the height the rest of the modal leaves on screen, so it always fits without scrolling
  const pageRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const page = pageRef.current;
    const viewer = viewerRef.current;
    if (!page || !viewer) return;
    const fit = () => {
      const modal = page.closest(".app-modal") as HTMLElement | null;
      const overlay = modal?.parentElement;
      const pad = overlay
        ? parseFloat(getComputedStyle(overlay).paddingTop) + parseFloat(getComputedStyle(overlay).paddingBottom)
        : 0;
      const border = modal ? modal.offsetHeight - modal.clientHeight : 0;
      const rest = page.scrollHeight - viewer.getBoundingClientRect().height;
      const room = Math.max(160, Math.floor(window.innerHeight - pad - border - rest));
      viewer.style.setProperty("--tools-viewer-max-h", `${room}px`);
    };
    fit();
    // the bar wraps to two rows on narrow windows, which changes what is left for the players
    const observer = new ResizeObserver(fit);
    observer.observe(page);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, []);

  const packReady = usePackReady(kind);
  const store = useToolsStore.getState();
  const tab = TABS.find((entry) => entry.kind === kind)!;
  const exportDir = lastExportDir(source);
  const fullRun = status === "preparing" || status === "running";
  const canExport = status === "done" && Boolean(outputPath) && !running;

  const chooseKind = (next: ToolKind) => {
    if (running || next === kind) return;
    store.setKind(next);
  };

  const pickFile = async () => {
    if (running) return;
    if (!packReady) {
      void ensureToolPack(kind);
      return;
    }
    const picked = await pickFlowClip();
    if (picked) store.setSource(picked);
  };

  const reveal = (path: string) => {
    void invoke("reveal_in_file_manager", { filePath: path }).catch((err) => console.warn(err));
  };

  const handleExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await exportTool();
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  // one line above the buttons, in the label row, so whatever it says never moves them out of line
  let statusLine: React.ReactNode = null;
  if (fullRun) {
    statusLine = (
      <>
        <span className="tools-run-status-text">{message}</span>
        {percent > 0 && <span className="tools-run-status-pct">{percent}%</span>}
      </>
    );
  } else if (exportedPath) {
    statusLine = (
      <>
        <FaCheckCircle className="tools-done-icon" aria-hidden="true" />
        <Tooltip content={exportedPath} maxWidth={420}>
          <span className="tools-run-status-text tools-run-status-done">{t("tools.saved", { name: exportedPath.split(/[/\\]/).pop() })}</span>
        </Tooltip>
        <button type="button" className="tools-link-btn tools-run-status-link" onClick={() => reveal(exportedPath)}>
          {t("tools.show")}
        </button>
      </>
    );
  } else if (status === "stopped") {
    statusLine = <span className="tools-run-status-text">{t("tools.stopped")}</span>;
  } else if (status === "error") {
    statusLine = <span className="tools-run-status-text tools-run-status-error">{t("tools.error")}</span>;
  }

  return (
    <div className="menu-page tools-page" ref={pageRef}>
      <div className="menu-header">
        <div className="menu-nav" role="tablist" aria-label={t("tools.tabsLabel")}>
          <div style={{ display: "inline-flex", gap: 8 }} data-tools-tour="tabs">
            {TABS.map((entry) => {
              const Icon = entry.icon;
              return (
                <button
                  key={entry.kind}
                  type="button"
                  role="tab"
                  aria-selected={kind === entry.kind}
                  className={`menu-nav-btn${kind === entry.kind ? " active" : ""}`}
                  onClick={() => chooseKind(entry.kind)}
                  disabled={running && kind !== entry.kind}
                >
                  <Icon className="menu-nav-icon" />
                  <span>{t(entry.labelKey)}</span>
                </button>
              );
            })}
          </div>
          <Tooltip content="Show walkthrough">
            <button
              type="button"
              className="menu-nav-btn"
              onClick={() => setTourSeen("tools", false)}
              aria-label="Show walkthrough"
              style={{ padding: "8px 10px" }}
            >
              <FaQuestionCircle className="menu-nav-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="tools-workspace">
        <section className="tools-viewer-col">
          {source && packReady && (
            <div className="tools-source-bar">
              <Tooltip content={source.path} maxWidth={480}>
                <span className="tools-source-name">
                  <FaFileVideo aria-hidden="true" />
                  <span>{source.label}</span>
                </span>
              </Tooltip>
              <div className="tools-source-actions">
                <button
                  type="button"
                  className="event-secondary-btn tools-small-btn"
                  onClick={() => void pickFile()}
                  disabled={running}
                >
                  <FaFolderOpen aria-hidden="true" /> {t("release202:importVideo")}
                </button>
                <button
                  type="button"
                  className="event-secondary-btn tools-small-btn"
                  onClick={() => store.setSource(null)}
                  disabled={running}
                >
                  <FaTimes aria-hidden="true" /> {t("settingsExport:features.storage.uninstall.remove")}</button>
              </div>
            </div>
          )}
          <div ref={viewerRef} data-tools-tour="viewer" className={`tools-viewer${!source || !packReady ? " is-empty" : ""}${dragging && packReady ? " is-drop-target" : ""}`}>
            {!packReady ? (
              <button type="button" className="tools-drop" onClick={() => void ensureToolPack(kind)}>
                <FaFileVideo className="tools-drop-icon" aria-hidden="true" />
                <span className="tools-drop-title">{t(`release202:${kind}Missing`)}</span>
                <span className="tools-drop-hint">{t(`release202:${kind}MissingHint`)}</span>
              </button>
            ) : source ? (
              <ToolsViewer />
            ) : (
              <button type="button" className="tools-drop" onClick={() => void pickFile()}>
                <FaFileVideo className="tools-drop-icon" aria-hidden="true" />
                <span className="tools-drop-title">{dragging ? t("tools.dropHere") : t("tools.dropVideo")}</span>
                <span className="tools-drop-hint">{t("tools.dropHint")}</span>
              </button>
            )}
          </div>
        </section>

        <section className="tools-bottom about-card">
          <div className="tools-bottom-intro">
            <div className="tools-panel-head">
              <h3 className="tools-panel-title">{t(tab.labelKey)}</h3>
              <p className="tools-panel-blurb">{t(tab.blurbKey)}</p>
            </div>
          </div>

          <div className="tools-fields" data-tools-tour="settings">
            {kind === "upscale" ? (
              <>
                <label className="tools-field">
                  <span className="tools-field-label">{t("tools.model")}</span>
                  <Dropdown
                    className="settings-wide-dropdown"
                    preferredDirection="up"
                    options={UPSCALE_MODEL_OPTIONS}
                    value={upscale.model}
                    onChange={(model) => store.setUpscale({ model: model as UpscaleModel })}
                    disabled={running}
                  />
                </label>
                <label className="tools-field">
                  <span className="tools-field-label">{t("tools.fileQuality")}</span>
                  <Dropdown
                    className="settings-wide-dropdown"
                    preferredDirection="up"
                    options={UPSCALE_QUALITY_OPTIONS}
                    value={upscale.quality}
                    onChange={(quality) => store.setUpscale({ quality: quality as UpscaleQuality })}
                    disabled={running}
                  />
                </label>
              </>
            ) : (
              <>
                <label className="tools-field">
                  <span className="tools-field-label">{t("tools.model")}</span>
                  <Dropdown
                    className="settings-wide-dropdown"
                    preferredDirection="up"
                    options={DEPTH_ENCODER_OPTIONS}
                    value={depth.encoder}
                    onChange={(encoder) => store.setDepth({ encoder: encoder as DepthEncoder })}
                    disabled={running}
                  />
                </label>
                <label className="tools-field">
                  <span className="tools-field-label">{t("tools.colors")}</span>
                  <Dropdown
                    className="settings-wide-dropdown"
                    preferredDirection="up"
                    options={DEPTH_COLORMAP_OPTIONS}
                    value={depth.colormap}
                    onChange={(colormap) => store.setDepth({ colormap: colormap as DepthColormap })}
                    disabled={running || depth.grayscale}
                  />
                </label>
                <div className="tools-field tools-field-inline">
                  <span className="tools-field-label">{t("tools.grayscale")}</span>
                  <label className="custom-checkbox" aria-label={t("tools.grayscale")}>
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={depth.grayscale}
                      onChange={(e) => store.setDepth({ grayscale: e.target.checked })}
                      disabled={running}
                    />
                    <span className="checkmark"></span>
                  </label>
                </div>
              </>
            )}

          </div>

          <div className="tools-field tools-run">
            <div className="tools-run-status" role="status">{statusLine}</div>

            {running ? (
              <button type="button" className="event-secondary-btn tools-run-btn" data-tools-tour="actions" onClick={() => void stopTool()}>
                <FaTimes aria-hidden="true" /> {t("tools.stop")}
              </button>
            ) : (
              <div className="tools-run-buttons" data-tools-tour="actions">
                <button
                  type="button"
                  className={`${canExport ? "event-secondary-btn" : "event-host-btn"} tools-run-btn`}
                  onClick={() => void runTool()}
                  disabled={!packReady || !source || exporting}
                >
                  <FaPlay aria-hidden="true" /> {canExport ? t(`tools.rerun.${kind}`) : t(`tools.run.${kind}`)}
                </button>
                <Tooltip content={exportDir ? t("tools.opensIn", { dir: exportDir }) : t("tools.chooseWhere")} maxWidth={420}>
                  <button
                    type="button"
                    className="event-host-btn tools-run-btn"
                    onClick={() => void handleExport()}
                    disabled={!canExport || exporting}
                  >
                    <FaFileExport aria-hidden="true" /> {exporting ? t("tools.exporting") : t("tools.export")}
                  </button>
                </Tooltip>
              </div>
            )}

            {fullRun && (
              <div className="progress-bar tools-run-bar">
                <div
                  className={`progress-fill${percent <= 0 ? " tools-progress-indeterminate" : ""}`}
                  style={{ width: percent <= 0 ? "35%" : `${percent}%` }}
                />
              </div>
            )}
            {status === "error" && error && (
              <div className="bugreport-alert error tools-alert" role="alert">
                {error}
              </div>
            )}
            {exportError && (
              <div className="bugreport-alert error tools-alert" role="alert">
                {exportError}
              </div>
            )}
          </div>
        </section>
      </div>
      {!toolsTourSeen && <ToolsTour />}
    </div>
  );
}

/** tools: one clip in, an upscaled copy or a depth map out, the two played side by side */
export default function ToolsModal() {
  const open = useUIStateStore((s) => s.toolsOpen);
  const closeTools = useUIStateStore((s) => s.closeTools);
  const { t } = useTranslation("scout");
  return (
    <ModalShell open={open} onClose={closeTools} label={t("tools.modalLabel")} className="tools-modal">
      <ToolsPage />
    </ModalShell>
  );
}
