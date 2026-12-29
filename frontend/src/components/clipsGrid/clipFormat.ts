import { t } from "../../i18n";
import type { ScoreKind } from "../../features/sceneScout/types";

export function formatClipTime(seconds?: number | null): string | null {
  if (typeof seconds !== "number" || isNaN(seconds)) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatClipDuration(
  startSec?: number | null,
  endSec?: number | null,
): string | null {
  if (typeof startSec !== "number" || isNaN(startSec)) return null;
  if (typeof endSec !== "number" || isNaN(endSec) || endSec <= startSec) return null;
  const diff = endSec - startSec;
  return diff < 60 ? `${diff.toFixed(1).replace(/\.0$/, "")}s` : formatClipTime(diff);
}

export function formatClipTimeframe(
  startSec?: number | null,
  endSec?: number | null,
  includeDuration: boolean = false
): string | null {
  if (typeof startSec !== "number" || isNaN(startSec)) return null;
  const startStr = formatClipTime(startSec);
  if (typeof endSec !== "number" || isNaN(endSec) || endSec <= startSec) {
    return startStr;
  }
  const endStr = formatClipTime(endSec);
  if (includeDuration) {
    const durStr = formatClipDuration(startSec, endSec);
    return `${startStr} - ${endStr} (${durStr})`;
  }
  return `${startStr} - ${endStr}`;
}

export type ScoreConfidenceTier = "low" | "fair" | "good" | "high" | "very_high";

export interface ScoreConfidence {
  label: string;
  tier: ScoreConfidenceTier;
}

export function getScoreConfidence(
  score?: number | null,
  scoreKind?: ScoreKind | null
): ScoreConfidence | null {
  if (typeof score !== "number" || isNaN(score)) return null;
  if (scoreKind === "image") {
    if (score >= 0.88) return { label: t("library:confidence.veryHigh"), tier: "very_high" };
    if (score >= 0.80) return { label: t("library:confidence.high"), tier: "high" };
    if (score >= 0.72) return { label: t("library:confidence.good"), tier: "good" };
    if (score >= 0.62) return { label: t("library:confidence.fair"), tier: "fair" };
    return { label: t("library:confidence.low"), tier: "low" };
  }
  if (scoreKind === "hybrid") {
    if (score >= 0.88) return { label: t("library:confidence.veryHigh"), tier: "very_high" };
    if (score >= 0.80) return { label: t("library:confidence.high"), tier: "high" };
    if (score >= 0.70) return { label: t("library:confidence.good"), tier: "good" };
    if (score >= 0.57) return { label: t("library:confidence.fair"), tier: "fair" };
    return { label: t("library:confidence.low"), tier: "low" };
  }
  if (score >= 0.30) return { label: t("library:confidence.veryHigh"), tier: "very_high" };
  if (score >= 0.24) return { label: t("library:confidence.high"), tier: "high" };
  if (score >= 0.18) return { label: t("library:confidence.good"), tier: "good" };
  if (score >= 0.12) return { label: t("library:confidence.fair"), tier: "fair" };
  return { label: t("library:confidence.low"), tier: "low" };
}

export function formatScoreWithConfidence(
  score?: number | null,
  scoreKind?: ScoreKind | null,
  breakdown?: { textScore?: number | null; imageScore?: number | null }
): string | null {
  if (typeof score !== "number" || isNaN(score)) return null;
  const pct = Math.round(score * 100);
  const conf = getScoreConfidence(score, scoreKind);
  const base = conf
    ? t("library:confidence.matchWithLabel", { pct, label: conf.label })
    : t("library:confidence.match", { pct });
  if (
    scoreKind === "hybrid" &&
    typeof breakdown?.textScore === "number" &&
    !isNaN(breakdown.textScore) &&
    typeof breakdown?.imageScore === "number" &&
    !isNaN(breakdown.imageScore)
  ) {
    const textPct = Math.round(breakdown.textScore * 100);
    const imagePct = Math.round(breakdown.imageScore * 100);
    return `${base}\n${t("library:confidence.hybridBreakdown", { textPct, imagePct })}`;
  }
  return base;
}
