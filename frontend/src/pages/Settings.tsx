import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FaSearch, FaTimes } from "react-icons/fa";

import GeneralSettings from "../components/settings/GeneralSettings";
import AppearanceSection from "../components/settings/AppearanceSection";
import FeaturesSection from "../components/settings/FeaturesSection";
import DiscordRPCSection from "../components/settings/DiscordRPCSection";
import ExportSection from "../components/settings/exportSettings/ExportSection";
import StorageSection from "../components/settings/StorageSection";
import { useUIStateStore } from "../stores/UIStore";
import { useTabKeys } from "../components/common/useTabKeys";

const PAGES = [
  { key: "general" },
  { key: "export" },
  { key: "storage" },
  { key: "appearance" },
  { key: "features" },
  { key: "discord" },
];

type SettingsProps = {
  onGeneralSettingsReset: () => void;
  onThemeReset: () => void;
};

export default function Settings({
  onGeneralSettingsReset,
  onThemeReset,
}: SettingsProps) {
  const { t } = useTranslation("shell");
  const activeTab = useUIStateStore((s) => s.settingsTab);
  const setActiveTab = useUIStateStore((s) => s.setSettingsTab);
  const [search, setSearch] = useState("");
  const [matchCount, setMatchCount] = useState<number | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const isSearching = search.trim().length > 0;
  useTabKeys(PAGES.map((page) => page.key), activeTab, setActiveTab);

  // Live inline DOM filter: when searching, mount all tabs and show only matching rows/sections directly
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;

    const q = search.trim().toLowerCase();
    const rows = Array.from(root.querySelectorAll<HTMLElement>(".setting-row"));
    const sections = Array.from(root.querySelectorAll<HTMLElement>(".settings-section, .settings-group"));

    if (!q) {
      rows.forEach((el) => el.classList.remove("is-search-hidden"));
      sections.forEach((el) => el.classList.remove("is-search-hidden"));
      setMatchCount(null);
      return;
    }

    const terms = q.split(/\s+/).filter(Boolean);
    let visibleRows = 0;

    rows.forEach((row) => {
      const text = (row.textContent ?? "").toLowerCase();
      const matched = terms.every((term) => text.includes(term));
      row.classList.toggle("is-search-hidden", !matched);
      if (matched) visibleRows += 1;
    });

    // Hide any section/group that has no visible setting rows inside it
    sections.forEach((sec) => {
      const secRows = Array.from(sec.querySelectorAll<HTMLElement>(".setting-row"));
      if (secRows.length === 0) {
        const text = (sec.textContent ?? "").toLowerCase();
        sec.classList.toggle("is-search-hidden", !terms.every((term) => text.includes(term)));
      } else {
        const hasVisible = secRows.some((r) => !r.classList.contains("is-search-hidden"));
        sec.classList.toggle("is-search-hidden", !hasVisible);
      }
    });

    setMatchCount(visibleRows);
  }, [search, activeTab]);

  return (
    <div className="menu-page settings-page">
      <div className="menu-header">
        <h2 className="menu-title">{t("settingsPage.title")}</h2>

        <div className="settings-search-wrap">
          <div className="settings-search-input-box">
            <FaSearch className="settings-search-icon" aria-hidden="true" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search settings directly (e.g. volume, mp4, theme, discord)..."
              aria-label="Search settings"
            />
            {search && (
              <button
                type="button"
                className="settings-search-clear"
                onClick={() => setSearch("")}
                aria-label="Clear search"
              >
                <FaTimes aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {!isSearching && (
          <div className="menu-nav">
            {PAGES.map((page) => (
              <button
                key={page.key}
                className={`menu-nav-btn${activeTab === page.key ? " active" : ""}`}
                data-getting-started={`settings-tab-${page.key}`}
                onClick={() => setActiveTab(page.key)}
              >
                {t(`settingsPage.tabs.${page.key}`)}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="menu-content">
        <div className="menu-section">
          <div
            ref={contentRef}
            className={`settings-tab-content${isSearching ? " is-searching" : ""}`}
          >
            {isSearching && matchCount === 0 && (
              <div className="settings-search-no-results">
                No settings match "{search.trim()}".
              </div>
            )}

            {(isSearching || activeTab === "general") && (
              <GeneralSettings onGeneralSettingsReset={onGeneralSettingsReset} />
            )}

            {(isSearching || activeTab === "export") && <ExportSection />}

            {(isSearching || activeTab === "storage") && <StorageSection />}

            {(isSearching || activeTab === "appearance") && (
              <AppearanceSection onThemeReset={onThemeReset} />
            )}

            {(isSearching || activeTab === "features") && <FeaturesSection />}

            {(isSearching || activeTab === "discord") && <DiscordRPCSection />}
          </div>
        </div>
      </div>
    </div>
  );
}
