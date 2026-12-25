import { create } from "zustand";
import { persist } from "zustand/middleware";
import { convertFileSrc } from "@tauri-apps/api/core";

export type ThemeSettings = {
  accentColor: string;
  backgroundGradientColor: string;
  backgroundImagePath: string | null;
  backgroundOpacity: number;
  backgroundBlur: number;
  gridPreviewSpeed: number;
  appFontFamily: string | null;
  appFontAdjust: number;
  showDownloadButton: boolean;
  showClipTimestamps: boolean;
  // clip tiles show "start - end" instead of only start
  showClipEndTime: boolean;
  // clip tiles show duration in bottom left on library and scene scout
  showClipDuration: boolean;
  widescreenClipTiles: boolean;
  // tint of left episode panel list box drawn at 22% over background
  episodePanelColor: string;
};

export type ThemeSettingsStore = ThemeSettings & {
  setAccentColor: (accent: string) => void;
  setBackgroundGradientColor: (gradientColor: string) => void;
  setBackgroundImagePath: (imagePath: string | null) => void;
  setBackgroundOpacity: (opacity: number) => void;
  setBackgroundBlur: (blur: number) => void;
  setGridPreviewSpeed: (speed: number) => void;
  setAppFontFamily: (font: string | null) => void;
  setAppFontAdjust: (adjust: number) => void;
  setShowDownloadButton: (showDownloadButton: boolean) => void;
  setShowClipTimestamps: (showClipTimestamps: boolean) => void;
  setShowClipDuration: (showClipDuration: boolean) => void;
  setWidescreenClipTiles: (widescreenClipTiles: boolean) => void;
  resetThemeSettings: () => void;
};

export const DEFAULT_THEME_SETTINGS: ThemeSettings = {
  accentColor: "#22c55e",
  backgroundGradientColor: "#001a00",
  backgroundImagePath: null,
  backgroundOpacity: 1.0,
  backgroundBlur: 0,
  gridPreviewSpeed: 1,
  appFontFamily: null,
  appFontAdjust: 0.47,
  showDownloadButton: true,
  showClipTimestamps: true,
  showClipEndTime: true,
  showClipDuration: false,
  widescreenClipTiles: false,
  episodePanelColor: "#000000",
};

export const useThemeSettingsStore = create<ThemeSettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_THEME_SETTINGS,

      setAccentColor: (accent) => set({ accentColor: accent }),
      setBackgroundGradientColor: (gradientColor) => set({ backgroundGradientColor: gradientColor }),
      setBackgroundImagePath: (imagePath) => set({ backgroundImagePath: imagePath }),
      setBackgroundOpacity: (opacity) => set({ backgroundOpacity: opacity }),
      setBackgroundBlur: (blur) => set({ backgroundBlur: blur }),
      setGridPreviewSpeed: (speed) => set({ gridPreviewSpeed: Math.max(0.25, Math.min(3, speed)) }),
      setAppFontFamily: (font) => set({ appFontFamily: font }),
      setAppFontAdjust: (adjust) => set({ appFontAdjust: Math.max(0.3, Math.min(0.7, adjust)) }),
      setShowDownloadButton: (showDownloadButton) => set({ showDownloadButton }),
      setShowClipTimestamps: (showClipTimestamps) => set({ showClipTimestamps }),
      setShowClipDuration: (showClipDuration) => set({ showClipDuration }),
      setWidescreenClipTiles: (widescreenClipTiles) => set({ widescreenClipTiles }),
      resetThemeSettings: () => set({ ...DEFAULT_THEME_SETTINGS }),
    }),
    {
      name: "amverge.theme.v2",
      version: 2,
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Partial<ThemeSettings>;
        if (version < 2) {
          return {
            ...DEFAULT_THEME_SETTINGS,
            ...state,
            // v2.0.2 enables show end time by default once
            showClipEndTime: true,
            showClipDuration: state.showClipDuration ?? false,
          };
        }
        return { ...DEFAULT_THEME_SETTINGS, ...state };
      },
    }
  )
);

const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "mkv", "avi", "m4v"]);

function getPathExtension(path: string): string {
  const cleanPath = path.split("?")[0];
  const dotIndex = cleanPath.lastIndexOf(".");
  if (dotIndex < 0) return "";
  return cleanPath.slice(dotIndex + 1).toLowerCase();
}

export function isVideoBackgroundPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return VIDEO_EXTENSIONS.has(getPathExtension(path));
}

function clampByte(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function hexToRgbTriplet(hex: string): string | null {
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;

  const r = clampByte(parseInt(cleaned.slice(0, 2), 16));
  const g = clampByte(parseInt(cleaned.slice(2, 4), 16));
  const b = clampByte(parseInt(cleaned.slice(4, 6), 16));
  return `${r} ${g} ${b}`;
}

/** returns black or white foreground with >=4.58:1 WCAG contrast over any solid hex accent */
export function getAccentContrastColor(hex: string): "#000000" | "#ffffff" {
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return "#000000";

  const linear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = linear(parseInt(cleaned.slice(0, 2), 16));
  const g = linear(parseInt(cleaned.slice(2, 4), 16));
  const b = linear(parseInt(cleaned.slice(4, 6), 16));
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const darkContrast = (luminance + 0.05) / 0.05;
  const lightContrast = 1.05 / (luminance + 0.05);
  return darkContrast >= lightContrast ? "#000000" : "#ffffff";
}

const CJK_FALLBACK_STACK =
  "'Noto Sans SC Variable', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', 'WenQuanYi Micro Hei'";

// native windows ui font with platform and cjk fallbacks
export const DEFAULT_FONT_STACK =
  `'Segoe UI Variable Text', 'Segoe UI', ${CJK_FALLBACK_STACK}, system-ui, -apple-system, BlinkMacSystemFont, sans-serif`;

export const JERSEY_FONT = "Jersey 10";
export const CJK_PIXEL_FONT = "Fusion Pixel 12px Proportional SC";
const JERSEY_FONT_STACK =
  `'Jersey 10', '${CJK_PIXEL_FONT}', system-ui, -apple-system, BlinkMacSystemFont, ${CJK_FALLBACK_STACK}, sans-serif`;

export function fontStackFor(family: string | null): string {
  if (family === JERSEY_FONT) return JERSEY_FONT_STACK;
  if (family) return `"${family}", ${DEFAULT_FONT_STACK}`;
  return DEFAULT_FONT_STACK;
}

export function applyThemeSettings(settings: ThemeSettings) {
  const root = document.documentElement;
  const body = document.body;

  root.style.setProperty("--accent", settings.accentColor);
  body.style.setProperty("--accent", settings.accentColor);

  root.style.setProperty("--bg-accent", settings.backgroundGradientColor);
  body.style.setProperty("--bg-accent", settings.backgroundGradientColor);

  const bgRgb = hexToRgbTriplet(settings.backgroundGradientColor);
  if (bgRgb) {
    root.style.setProperty("--bg-accent-rgb", bgRgb);
    body.style.setProperty("--bg-accent-rgb", bgRgb);
  }

  const rgb = hexToRgbTriplet(settings.accentColor);
  if (rgb) {
    root.style.setProperty("--accent-rgb", rgb);
    body.style.setProperty("--accent-rgb", rgb);
  }

  const accentContrast = getAccentContrastColor(settings.accentColor);
  root.style.setProperty("--accent-contrast", accentContrast);
  body.style.setProperty("--accent-contrast", accentContrast);

  const panelRgb = hexToRgbTriplet(settings.episodePanelColor ?? DEFAULT_THEME_SETTINGS.episodePanelColor);
  if (panelRgb) {
    root.style.setProperty("--side-panel-rgb", panelRgb);
    body.style.setProperty("--side-panel-rgb", panelRgb);
    root.style.setProperty("--episode-panel-rgb", panelRgb);
    body.style.setProperty("--episode-panel-rgb", panelRgb);
  }

  let bgValue = "none";
  if (settings.backgroundImagePath && !isVideoBackgroundPath(settings.backgroundImagePath)) {
    const [cleanPath, query] = settings.backgroundImagePath.split("?");
    const src = convertFileSrc(cleanPath);
    bgValue = query ? `url("${src}?${query}")` : `url("${src}")`;
  }

  root.style.setProperty("--app-bg-image", bgValue);
  body.style.setProperty("--app-bg-image", bgValue);

  root.style.setProperty("--app-bg-opacity", String(settings.backgroundOpacity));
  body.style.setProperty("--app-bg-opacity", String(settings.backgroundOpacity));

  root.style.setProperty("--app-bg-blur", `${settings.backgroundBlur}px`);
  body.style.setProperty("--app-bg-blur", `${settings.backgroundBlur}px`);

  const clipTileAspect = settings.widescreenClipTiles ? "16 / 9" : "1 / 1";
  root.style.setProperty("--clip-tile-aspect", clipTileAspect);
  body.style.setProperty("--clip-tile-aspect", clipTileAspect);

  const family = settings.appFontFamily;
  const appFont = fontStackFor(family);
  root.style.setProperty("--app-font", appFont);
  body.style.setProperty("--app-font", appFont);

  // preserve native sizing at default while keeping explicit size adjustments
  const sizeAdjust = (settings.appFontAdjust ?? 0.47) * (family ? 1 : 0.52 / 0.47);
  const nativeDefault = !family && Math.abs((settings.appFontAdjust ?? 0.47) - 0.47) < 0.0001;
  const fontAdjust = family === JERSEY_FONT || nativeDefault ? "none" : String(sizeAdjust);
  root.style.setProperty("--app-font-adjust", fontAdjust);
  body.style.setProperty("--app-font-adjust", fontAdjust);
}

export function getDarkerColor(hex: string, factor = 0.5): string {
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return "#000000";

  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);

  const dr = clampByte(r * factor);
  const dg = clampByte(g * factor);
  const db = clampByte(b * factor);

  const toHex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${toHex(dr)}${toHex(dg)}${toHex(db)}`;
}
