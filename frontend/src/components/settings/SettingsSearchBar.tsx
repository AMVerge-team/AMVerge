import { useMemo, useRef, useState } from "react";
import { FaSearch, FaTimes } from "react-icons/fa";

import { useUIStateStore } from "../../stores/UIStore";
import { useSettingsSectionsStore } from "../../stores/settingsSectionsStore";

type SettingsSearchItem = {
  id: string;
  tab: "general" | "export" | "storage" | "appearance" | "features" | "discord";
  tabLabel: string;
  sectionKey?: string;
  label: string;
  hint: string;
  keywords: string[];
};

const SETTINGS_INDEX: SettingsSearchItem[] = [
  // General
  { id: "language", tab: "general", tabLabel: "General", label: "Language", hint: "Change the app display language", keywords: ["locale", "translate", "english"] },
  { id: "scene-detection", tab: "general", tabLabel: "General", sectionKey: "general.import", label: "Scene Detection Method", hint: "AI Scene Detection, Keyframe, or No Detection", keywords: ["import", "cut", "split", "transnet", "keyframe", "ai"] },
  { id: "preview-method", tab: "general", tabLabel: "General", sectionKey: "general.preview", label: "Preview Method (Video / WebP)", hint: "Fix laggy previews on slower PCs", keywords: ["lag", "slow", "webp", "video", "performance", "choppy"] },
  { id: "reencode-previews", tab: "general", tabLabel: "General", sectionKey: "general.preview", label: "Fix Unplayable Previews (HEVC)", hint: "Re-encode HEVC videos if previews stay black", keywords: ["hevc", "h265", "black", "broken", "proxy", "reencode"] },
  { id: "gpu-decoding", tab: "general", tabLabel: "General", sectionKey: "general.preview", label: "GPU Decoding", hint: "Use graphics card for faster preview decoding", keywords: ["hardware", "nvdec", "lag", "slow", "gpu"] },
  { id: "hover-audio", tab: "general", tabLabel: "General", sectionKey: "general.preview", label: "Hover Audio & Playback Volume", hint: "Hear audio on clip hover and adjust volume", keywords: ["sound", "mute", "loud", "volume", "audio"] },
  { id: "scout-indexing", tab: "general", tabLabel: "General", sectionKey: "general.sceneScout", label: "Scene Scout Indexing Quality", hint: "Balance search accuracy vs indexing speed", keywords: ["scout", "search", "index", "quality", "speed", "backup"] },
  { id: "reset-general", tab: "general", tabLabel: "General", label: "Reset General Settings", hint: "Restore default general preferences", keywords: ["default", "reset"] },

  // Export
  { id: "export-presets", tab: "export", tabLabel: "Export", sectionKey: "export.profile", label: "Export Quick Presets & Profiles", hint: "Standard MP4, Instant Cut, or After Effects ProRes", keywords: ["mp4", "mov", "prores", "after effects", "premiere", "davinci", "preset", "profile"] },
  { id: "export-workflow", tab: "export", tabLabel: "Export", sectionKey: "export.workflow", label: "Export Workflow (Re-encode vs Instant Cut)", hint: "Exact frame cuts vs fast stream copy", keywords: ["remux", "copy", "fast", "exact", "encode"] },
  { id: "export-open-folder", tab: "export", tabLabel: "Export", sectionKey: "export.workflow", label: "Open Folder After Export", hint: "Reveal exported clips in File Explorer / Finder", keywords: ["explorer", "finder", "folder", "reveal"] },
  { id: "export-advanced", tab: "export", tabLabel: "Export", sectionKey: "export.advanced", label: "Advanced Encoding (Codec, Audio, GPU, Parallel)", hint: "H.264, H.265, ProRes, AAC, PCM, NVENC", keywords: ["codec", "h264", "h265", "nvenc", "gpu", "cpu", "audio", "aac", "pcm", "parallel", "crf"] },

  // Storage
  { id: "storage-locations", tab: "storage", tabLabel: "Storage", label: "Storage Folders & Move Data", hint: "Change where episodes and AI files are stored", keywords: ["disk", "space", "drive", "folder", "path", "move", "gb"] },
  { id: "storage-cleanup", tab: "storage", tabLabel: "Storage", label: "Clear Cache, Episodes & Scenepacks", hint: "Free up disk space or uninstall AI packs", keywords: ["delete", "clear", "cache", "free", "space", "uninstall", "clean"] },

  // Appearance
  { id: "theme-colors", tab: "appearance", tabLabel: "Appearance", label: "Accent Color & Theme", hint: "Customize accent color and background", keywords: ["color", "purple", "dark", "theme", "wallpaper", "background"] },
  { id: "ui-font", tab: "appearance", tabLabel: "Appearance", label: "App Font & Text Size", hint: "Change interface font family", keywords: ["font", "text", "pixel", "size"] },
  { id: "clip-tiles", tab: "appearance", tabLabel: "Appearance", label: "Clip Tiles (Widescreen, Timestamps, Hover Speed)", hint: "Customize how clips look in the grid", keywords: ["grid", "tile", "widescreen", "timestamp", "speed", "download"] },

  // Features
  { id: "ai-features", tab: "features", tabLabel: "Features", sectionKey: "features.list", label: "AI Features & Packs (Scene Scout, Upscale, Depth)", hint: "Enable, install, or remove optional AI features", keywords: ["ai", "install", "download", "upscale", "depth", "scout", "pytorch"] },
  { id: "ai-models", tab: "features", tabLabel: "Features", label: "AI Model Weights", hint: "Download or delete upscale and depth models", keywords: ["model", "weights", "realesrgan", "depth"] },

  // Discord
  { id: "discord-rpc", tab: "discord", tabLabel: "Discord", label: "Discord Rich Presence", hint: "Show what you're editing on your Discord profile", keywords: ["rpc", "status", "activity", "profile", "discord"] },
];

export default function SettingsSearchBar() {
  const setActiveTab = useUIStateStore((s) => s.setSettingsTab);
  const setSectionOpen = useSettingsSectionsStore((s) => s.setSectionOpen);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return SETTINGS_INDEX.filter((item) => {
      const haystack = `${item.label} ${item.hint} ${item.tabLabel} ${item.keywords.join(" ")}`.toLowerCase();
      return haystack.includes(q);
    }).slice(0, 7);
  }, [query]);

  const jumpTo = (item: SettingsSearchItem) => {
    setActiveTab(item.tab);
    if (item.sectionKey) setSectionOpen(item.sectionKey, true);
    setQuery("");
    setOpen(false);
  };

  return (
    <div
      className="settings-search-wrap"
      ref={wrapRef}
      onBlur={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <div className="settings-search-input-box">
        <FaSearch className="settings-search-icon" aria-hidden="true" />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder="Search settings (e.g. lag, mp4, volume, folder)..."
          aria-label="Search settings"
        />
        {query && (
          <button
            type="button"
            className="settings-search-clear"
            onClick={() => setQuery("")}
            aria-label="Clear search"
          >
            <FaTimes aria-hidden="true" />
          </button>
        )}
      </div>

      {open && query.trim().length > 0 && (
        <div className="settings-search-dropdown" role="listbox">
          {results.length === 0 ? (
            <div className="settings-search-empty">No settings match "{query.trim()}".</div>
          ) : (
            results.map((item) => (
              <button
                key={item.id}
                type="button"
                className="settings-search-item"
                onClick={() => jumpTo(item)}
              >
                <span className="settings-search-item-top">
                  <span className="settings-search-item-label">{item.label}</span>
                  <span className="settings-search-item-tab">{item.tabLabel}</span>
                </span>
                <span className="settings-search-item-hint">{item.hint}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
