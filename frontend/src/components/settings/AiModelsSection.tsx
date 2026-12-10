import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";

import SettingRow from "../common/SettingRow";
import { useAiDepsStore } from "../../stores/aiDepsStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import {
  formatBytes,
  isPackInstalled,
  type AiPackId,
} from "../../features/aiDeps/packs";
import { UPSCALE_MODEL_OPTIONS } from "../../features/export/postPasses";

type ModelInfo = {
  key: string;
  name: string;
  method: string;
  file: string;
  sizeBytes: number;
  downloaded: boolean;
  /** short variant name, e.g. "small". empty for models without one */
  label?: string;
  /** one line on the trade-off this variant makes */
  summary?: string;
};

type ModelsList = {
  depth: ModelInfo[];
  upscale: ModelInfo[];
  vocals: ModelInfo[];
  characters?: ModelInfo[];
};

type ActionResult = {
  ok: boolean;
  action: string;
  key: string;
  message: string;
};

type Category = "depth" | "upscale" | "vocals" | "characters";

const CATEGORY_PACK: Record<Category, AiPackId> = {
  depth: "depth",
  upscale: "upscale",
  vocals: "vocals",
  characters: "characters",
};

const OFFERED_UPSCALE_MODELS = new Set<string>(UPSCALE_MODEL_OPTIONS.map((option) => option.value));

/** downloads or deletes the depth and upscale model weights the export settings use */
export default function AiModelsSection() {
  const { t } = useTranslation("settingsExport");
  const aiStatus = useAiDepsStore((s) => s.status);
  const vocalIsolationEnabled = useGeneralSettingsStore((s) => s.vocalIsolationEnabled);
  const [models, setModels] = useState<ModelsList | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const depthInstalled = isPackInstalled(aiStatus, "depth");
  const upscaleInstalled = isPackInstalled(aiStatus, "upscale");
  const vocalsInstalled = vocalIsolationEnabled && isPackInstalled(aiStatus, "vocals");
  const charactersEnabled = useGeneralSettingsStore((s) => s.characterRecognitionEnabled);
  const charactersInstalled = charactersEnabled && isPackInstalled(aiStatus, "characters");

  const load = useCallback(async () => {
    try {
      const data = await invoke<ModelsList>("list_models");
      setModels(data);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, depthInstalled, upscaleInstalled, vocalsInstalled, charactersInstalled]);

  const act = async (key: string, kind: "download" | "delete") => {
    setBusyKey(`${kind}:${key}`);
    setError(null);
    try {
      const res = await invoke<ActionResult>(
        kind === "download" ? "download_model" : "delete_model",
        { key },
      );
      if (!res.ok) setError(res.message);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyKey(null);
      await load();
    }
  };

  const renderGroup = (category: Category) => {
    const installed =
      category === "depth"
        ? depthInstalled
        : category === "upscale"
          ? upscaleInstalled
          : category === "vocals"
            ? vocalsInstalled
            : charactersInstalled;
    const list = (models?.[category] ?? []).filter(
      (model) => category !== "upscale" || OFFERED_UPSCALE_MODELS.has(model.key),
    );
    const categoryLabel =
      category === "characters"
        ? t("models.categories.characters", { defaultValue: "Character Recognition" })
        : t(`models.categories.${category}`);
    const turnOnLabel =
      category === "characters"
        ? t("models.turnOn.characters", { defaultValue: "Turn on Character Recognition in Features to download models." })
        : t(`models.turnOn.${CATEGORY_PACK[category]}`);

    return (
      <div key={category} style={{ marginBottom: 16 }}>
        <SettingRow
          label={categoryLabel}
          description={
            installed
              ? t("models.description")
              : turnOnLabel
          }
          control={
            installed ? (
              <span className="settings-value" style={{ width: "auto", fontSize: "0.85rem", opacity: 0.8 }}>
                {models === null
                  ? t("models.loading")
                  : t("models.count", { count: list.length })}
              </span>
            ) : (
              <span className="aid-state">{t("models.notAvailable")}</span>
            )
          }
        />
        {installed && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4, paddingLeft: 12, borderLeft: "2px solid rgb(var(--accent-rgb) / 0.25)" }}>
            {list.map((model) => renderModel(model, true))}
          </div>
        )}
      </div>
    );
  };

  const renderModel = (model: ModelInfo, enabled: boolean) => {
    const busy = busyKey !== null;
    const isBusy =
      busyKey === `download:${model.key}` || busyKey === `delete:${model.key}`;

    return (
      <div
        key={model.key}
        className="aid-pack-row"
        style={{
          justifyContent: "space-between",
          opacity: enabled ? 1 : 0.5,
          padding: "8px 12px",
          background: "rgba(255, 255, 255, 0.03)",
          border: "1px solid rgba(255, 255, 255, 0.08)",
          borderRadius: "var(--radius-md)",
          transition: "border-color 0.15s ease",
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <span style={{ fontWeight: 600, fontSize: "0.92rem", color: "#ffffff", letterSpacing: "0.3px" }}>
              {model.name}
            </span>
            {model.label && (
              <span
                style={{
                  padding: "1px 7px",
                  borderRadius: 999,
                  background: "rgb(var(--accent-rgb) / 0.14)",
                  border: "1px solid rgb(var(--accent-rgb) / 0.3)",
                  color: "var(--accent)",
                  fontSize: "0.7rem",
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                }}
              >
                {model.label}
              </span>
            )}
            <span style={{ fontSize: "0.78rem", color: "rgba(255, 255, 255, 0.45)", fontFamily: "monospace" }}>
              {model.sizeBytes > 0 ? formatBytes(model.sizeBytes) : "-"}
            </span>
          </div>

          {/* What the variant costs and buys, so the choice is not three names
              that differ only by a letter. */}
          {model.summary && (
            <p
              style={{
                margin: "3px 0 0",
                fontFamily: "var(--ui-font)",
                fontSize: "0.76rem",
                lineHeight: 1.35,
                color: "rgba(255, 255, 255, 0.5)",
              }}
            >
              {model.summary}
            </p>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span
            className={`aid-state${model.downloaded ? " installed" : ""}`}
            style={{
              padding: "2px 8px",
              borderRadius: "var(--radius-xs)",
              fontSize: "0.72rem",
              background: model.downloaded ? "rgb(var(--accent-rgb) / 0.12)" : "rgba(255, 255, 255, 0.04)",
              border: `1px solid ${model.downloaded ? "rgb(var(--accent-rgb) / 0.3)" : "rgba(255, 255, 255, 0.08)"}`,
            }}
          >
            {model.downloaded ? t("models.downloaded") : t("models.notDownloaded")}
          </span>

          {enabled ? (
            model.downloaded ? (
              <button
                type="button"
                className="aid-btn"
                onClick={() => void act(model.key, "delete")}
                disabled={busy}
                style={{ height: 26, padding: "0 10px", fontSize: "0.75rem", display: "inline-flex", alignItems: "center" }}
              >
                {isBusy ? "…" : t("common:delete")}
              </button>
            ) : (
              <button
                type="button"
                className="aid-btn aid-btn-primary"
                onClick={() => void act(model.key, "download")}
                disabled={busy}
                style={{ height: 26, padding: "0 10px", fontSize: "0.75rem", display: "inline-flex", alignItems: "center" }}
              >
                {isBusy ? t("models.downloading") : t("models.download")}
              </button>
            )
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <>
      {renderGroup("depth")}
      {renderGroup("upscale")}
      {renderGroup("vocals")}
      {renderGroup("characters")}

      {error ? <p className="pxm-errors" style={{ marginTop: 8 }}>{error}</p> : null}
    </>
  );
}
