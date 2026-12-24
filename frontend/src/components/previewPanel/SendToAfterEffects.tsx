import React from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { isMergedClip } from "../../features/clips/mergeClips";
import { isRemoteMediaUrl } from "../../features/sceneScout/tutorialDemo";
import { isMacPlatform } from "../../features/shortcuts/matcher";
import { selectOverlayOpen, useUIStateStore } from "../../stores/UIStore";
import type { ClipItem } from "../../types/domain";

export type SceneRange = { videoPath: string; startSec: number; endSec: number };

const BLOCKING_MODAL_SELECTOR =
  "[aria-modal='true'], .loading-overlay, .modal-overlay, .app-modal-overlay, .command-palette-overlay, .episode-modal-overlay, .crop-modal-overlay, .pxm-overlay, .startup-notification-overlay, .shortcuts-modal-overlay";

export function isAfterEffectsSupportedPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return isMacPlatform() || /win/i.test(navigator.platform || navigator.userAgent || "");
}

export function resolveAfterEffectsScene(
  clip:
    | Pick<ClipItem, "database" | "originalPath" | "src" | "startSec" | "endSec" | "mergedClips" | "mergedSrcs">
    | null
    | undefined,
): SceneRange | null {
  if (!clip?.database || isMergedClip(clip as ClipItem)) return null;
  const videoPath = clip.originalPath || clip.src;
  if (!videoPath || isRemoteMediaUrl(videoPath)) return null;
  if (
    typeof clip.startSec !== "number" ||
    typeof clip.endSec !== "number" ||
    !Number.isFinite(clip.startSec) ||
    !Number.isFinite(clip.endSec) ||
    clip.startSec < 0 ||
    clip.endSec <= clip.startSec
  ) {
    return null;
  }
  return { videoPath, startSec: clip.startSec, endSec: clip.endSec };
}

function isModalOpen(): boolean {
  const ui = useUIStateStore.getState();
  return (
    selectOverlayOpen(ui) ||
    ui.commandPaletteOpen ||
    ui.quickMenuOpen ||
    Boolean(document.querySelector(BLOCKING_MODAL_SELECTOR))
  );
}

export function SendToAfterEffects({
  scene,
  active = true,
}: {
  scene: SceneRange | null;
  active?: boolean;
}) {
  const { t } = useTranslation("preview");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const button = React.useRef<HTMLButtonElement>(null);
  const isMac = isMacPlatform();

  React.useEffect(() => {
    if (!active || !scene) return;
    const onKey = (event: KeyboardEvent) => {
      const hasMod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (
        !hasMod ||
        !event.altKey ||
        event.shiftKey ||
        event.code !== "KeyJ" ||
        event.repeat ||
        event.defaultPrevented
      ) {
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.closest("input, textarea, select, [contenteditable='true']"))
      ) {
        return;
      }
      if (isModalOpen()) return;
      event.preventDefault();
      button.current?.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, Boolean(scene), isMac]);

  async function send() {
    if (!scene || busy) return;
    setBusy(true);
    setError("");
    try {
      await invoke("send_scene_to_after_effects", { ...scene });
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="export-after-effects">
      <button
        ref={button}
        type="button"
        className="buttons"
        disabled={!scene || busy}
        title={t("export.afterEffectsHint", { shortcut: isMac ? "Cmd+Option+J" : "Ctrl+Alt+J" })}
        aria-keyshortcuts={isMac ? "Meta+Alt+J" : "Control+Alt+J"}
        onClick={send}
      >
        {t("export.sendToAE")}
        {busy && "…"}
      </button>
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
