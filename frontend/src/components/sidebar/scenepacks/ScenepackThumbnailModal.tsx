import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FaImage } from '../../icons/animated';

import { useGeneralSettingsStore } from "../../../stores/settingsStore";
import { mediaSrc } from "../../../utils/mediaSrc";
import { useEscapeToClose } from "../../common/useEscapeToClose";

const ACCEPTED = ["png", "jpg", "jpeg", "webp", "gif"];

/** sets a scenepack's cover from a drop or picker; gifs stay animated, and the file is copied into the pack */
export default function ScenepackThumbnailModal({
  scenepackId,
  currentThumbnail,
  onClose,
  onSaved,
}: {
  scenepackId: string;
  currentThumbnail: string | null;
  onClose: () => void;
  onSaved: (thumbnail: string | null) => void;
}) {
  const { t } = useTranslation("library");
  // same storage root the other scenepack commands resolve against
  const episodesPath = useGeneralSettingsStore((s) => s.episodesPath);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [brokenPreview, setBrokenPreview] = useState<string | null>(null);
  const unlistenRef = useRef<(() => void) | null>(null);

  useEscapeToClose(onClose);

  // the webview's drop event has no path, so the file comes from tauri's drag-drop event
  useEffect(() => {
    let cancelled = false;

    void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
      getCurrentWebview()
        .onDragDropEvent((event) => {
          if (event.payload.type === "over") {
            setDragging(true);
            return;
          }
          if (event.payload.type === "leave") {
            setDragging(false);
            return;
          }
          if (event.payload.type === "drop") {
            setDragging(false);
            const first = event.payload.paths[0];
            if (first) void save(first);
          }
        })
        .then((unlisten) => {
          if (cancelled) unlisten();
          else unlistenRef.current = unlisten;
        })
    );

    return () => {
      cancelled = true;
      unlistenRef.current?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenepackId]);

  const save = async (sourcePath: string) => {
    const extension = sourcePath.split(".").pop()?.toLowerCase() ?? "";
    if (!ACCEPTED.includes(extension)) {
      setError(t("scenepacks.thumbnail.invalidType"));
      return;
    }

    setBusy(true);
    setError("");

    try {
      const stored = await invoke<string>("save_scenepack_thumbnail", {
        scenepackId,
        sourcePath,
        customPath: episodesPath || null,
      });
      onSaved(stored);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const browse = async () => {
    const picked = await openDialog({
      multiple: false,
      filters: [{ name: t("scenepacks.thumbnail.filterName"), extensions: ACCEPTED }],
    });
    if (typeof picked === "string") void save(picked);
  };

  return (
    <div className="episode-modal-overlay" onClick={onClose}>
      <div className="episode-modal" onClick={(e) => e.stopPropagation()}>
        <div className="episode-modal-title">{t("scenepacks.menu.changeThumbnail")}</div>

        <button
          type="button"
          className={`scenepack-thumb-drop${dragging ? " is-dragging" : ""}`}
          onClick={browse}
          disabled={busy}
        >
          {currentThumbnail && brokenPreview !== currentThumbnail ? (
            <img
              className="scenepack-thumb-preview"
              src={mediaSrc(currentThumbnail)}
              alt=""
              draggable={false}
              onError={() => setBrokenPreview(currentThumbnail)}
            />
          ) : (
            <FaImage aria-hidden="true" className="scenepack-thumb-icon" />
          )}
          <span>
            {busy ? t("scenepacks.thumbnail.saving") : t("scenepacks.thumbnail.dropHint")}
          </span>
          <span className="scenepack-thumb-hint">{t("scenepacks.thumbnail.formats")}</span>
        </button>

        {error && <p className="events-error">{error}</p>}

        <div className="episode-modal-actions">
          <button type="button" className="episode-modal-btn" onClick={onClose}>
            {t("common:cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
