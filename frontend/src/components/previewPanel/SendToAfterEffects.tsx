import React from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";

type SceneRange = { videoPath: string; startSec: number; endSec: number };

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

  React.useEffect(() => {
    if (!scene || !active) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.altKey || event.shiftKey || event.metaKey ||
          event.code !== "KeyJ" || event.repeat || event.defaultPrevented) return;
      if (event.target instanceof HTMLElement &&
          event.target.closest("input, textarea, select, [contenteditable=true]")) return;
      event.preventDefault();
      button.current?.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [Boolean(scene), active]);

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
      <button ref={button} type="button" className="buttons" disabled={!scene || busy}
        title={t("export.afterEffectsHint")} aria-keyshortcuts="Control+Alt+J" onClick={send}>
        {t("export.sendToAE")}{busy && "…"}
      </button>
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
