import { act } from "react";
import { createRoot } from "react-dom/client";
import i18next from "i18next";
import { describe, expect, it } from "vitest";
import ModalShell from "../components/common/ModalShell";
import { COLOR_PRESETS } from "../features/theme/colorPresets";
import {
  applyThemeSettings,
  DEFAULT_THEME_SETTINGS,
  getAccentContrastColor,
} from "../stores/themeSettingsStore";
import roShell from "../i18n/locales/ro-RO/shell.json";
import roJobs from "../i18n/locales/ro-RO/jobs.json";
import enShell from "../i18n/locales/en/shell.json";
import enJobs from "../i18n/locales/en/jobs.json";
import frShell from "../i18n/locales/fr-FR/shell.json";

const cssModules = import.meta.glob<string>("../styles/**/*.css", {
  query: "?raw",
  import: "default",
  eager: true,
});

function relativeLuminance(hex: string): number {
  const clean = hex.replace(/^#/, "");
  const channel = (start: number) => {
    const s = parseInt(clean.slice(start, start + 2), 16) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function contrastRatio(hexA: string, hexB: string): number {
  const a = relativeLuminance(hexA);
  const b = relativeLuminance(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("VIS-1 CSS validity, theme contrast, focus trap, and CLDR plurals", () => {
  it("contains zero invalid rgba(var(--accent-rgb), ...) rules or undefined --accent-color references", () => {
    const entries = Object.entries(cssModules);
    expect(entries.length).toBeGreaterThan(50);

    const invalidRgba: string[] = [];
    const badAccentColorVar: string[] = [];

    for (const [rel, raw] of entries) {
      const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of stripped.matchAll(/rgba\(\s*var\(\s*--accent-rgb(?:\s*,[^)]+)?\)\s*,[^)]+\)/g)) {
        invalidRgba.push(`${rel}: ${m[0]}`);
      }
      if (/var\(\s*--accent-color\b/.test(stripped)) {
        badAccentColorVar.push(rel);
      }
    }

    expect(invalidRgba).toEqual([]);
    expect(badAccentColorVar).toEqual([]);
  });

  it("computes >=4.5:1 WCAG contrast for every built-in accent preset and extreme custom colors", () => {
    const samples = [
      ...COLOR_PRESETS.map((p) => p.accent),
      "#000000",
      "#1e1b4b",
      "#ff3e9d",
      "#00d4ff",
      "#f59e0b",
      "#ffffff",
    ];

    for (const accent of samples) {
      const fg = getAccentContrastColor(accent);
      expect(contrastRatio(accent, fg)).toBeGreaterThanOrEqual(4.5);
    }

    expect(getAccentContrastColor("#ffffff")).toBe("#000000");
    expect(getAccentContrastColor("#000000")).toBe("#ffffff");

    applyThemeSettings({ ...DEFAULT_THEME_SETTINGS, accentColor: "#ffffff" });
    expect(document.documentElement.style.getPropertyValue("--accent-contrast")).toBe("#000000");

    applyThemeSettings({ ...DEFAULT_THEME_SETTINGS, accentColor: "#1e1b4b" });
    expect(document.documentElement.style.getPropertyValue("--accent-contrast")).toBe("#ffffff");
  });

  it("traps Tab/Shift+Tab inside ModalShell and restores focus on close", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const trigger = document.createElement("button");
    trigger.textContent = "Open Settings";
    document.body.appendChild(trigger);
    trigger.focus();

    // jsdom returns empty DOMRectList for getClientRects by default; mock non-empty rects for visible focusables
    const origRects = HTMLElement.prototype.getClientRects;
    HTMLElement.prototype.getClientRects = function () {
      return [{ width: 40, height: 24, top: 0, left: 0, right: 40, bottom: 24, x: 0, y: 0, toJSON() {} }] as unknown as DOMRectList;
    };

    const root = createRoot(host);
    const renderModal = (open: boolean) => (
      <ModalShell open={open} onClose={() => {}} label="Settings">
        <button type="button" id="modal-first">First</button>
        <button type="button" id="modal-last">Last</button>
      </ModalShell>
    );

    try {
      await act(async () => {
        root.render(renderModal(true));
      });
      await act(async () => {
        await new Promise((r) => requestAnimationFrame(() => r(undefined)));
        await new Promise((r) => setTimeout(r, 30));
      });

      const dialog = host.querySelector<HTMLElement>("[role='dialog']")!;
      const closeBtn = host.querySelector<HTMLElement>(".app-modal-close")!;
      const lastBtn = host.querySelector<HTMLElement>("#modal-last")!;
      expect(dialog.contains(document.activeElement)).toBe(true);

      // Tab from last element wraps to first (close button)
      lastBtn.focus();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(closeBtn);

      // Shift+Tab from first element wraps to last
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(lastBtn);

      // Focus outside dialog is pulled back inside on Tab
      trigger.focus();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
      expect(dialog.contains(document.activeElement)).toBe(true);

      // Closing restores focus to original trigger
      await act(async () => {
        root.render(renderModal(false));
      });
      expect(document.activeElement).toBe(trigger);
    } finally {
      HTMLElement.prototype.getClientRects = origRects;
      await act(async () => root.unmount());
      host.remove();
      trigger.remove();
    }
  });

  it("resolves Romanian _few (0, 2..19) and French _many (1000000) plurals without English fallback", async () => {
    const inst = i18next.createInstance();
    await inst.init({
      lng: "ro-RO",
      fallbackLng: "en",
      ns: ["shell", "jobs"],
      defaultNS: "shell",
      resources: {
        en: { shell: enShell, jobs: enJobs },
        "ro-RO": { shell: roShell, jobs: roJobs },
        "fr-FR": { shell: frShell },
      },
      interpolation: { escapeValue: false },
    });

    for (const count of [0, 2, 4, 5, 19]) {
      expect(inst.t("shell:navbar.gridCols", { count })).toBe(`Grila: <strong>${count}</strong> col`);
      expect(inst.t("shell:sidebar.newEvents", { count })).toBe(`${count} evenimente noi`);
    }
    expect(inst.t("jobs:v1Import.episodesInLibrary", { count: 1 })).toBe("1 episod in libraria ta");
    expect(inst.t("jobs:v1Import.episodesInLibrary", { count: 4 })).toBe("4 episoade in libraria ta");

    await inst.changeLanguage("fr-FR");
    expect(inst.t("shell:sidebar.newEvents", { count: 1000000 })).toBe("1000000 nouveaux événements");
    expect(inst.t("shell:navbar.gridCols", { count: 1000000 })).toContain("colonnes");
  });
});
