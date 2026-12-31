import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FaDiscord,
  FaFileExport,
  FaHdd,
  FaMagic,
  FaPalette,
  FaSearch,
  FaSlidersH,
  FaTimes,
} from "react-icons/fa";

import GeneralSettings from "../components/settings/GeneralSettings";
import AppearanceSection from "../components/settings/AppearanceSection";
import FeaturesSection from "../components/settings/FeaturesSection";
import DiscordRPCSection from "../components/settings/DiscordRPCSection";
import ExportSection from "../components/settings/exportSettings/ExportSection";
import StorageSection from "../components/settings/StorageSection";
import { useUIStateStore } from "../stores/UIStore";
import { useTabKeys } from "../components/common/useTabKeys";
import { SETTINGS_TABS, type SettingsTabId } from "../features/navigation/registry";

const TAB_ICONS: Record<SettingsTabId, typeof FaSlidersH> = {
  general: FaSlidersH,
  export: FaFileExport,
  storage: FaHdd,
  appearance: FaPalette,
  features: FaMagic,
  discord: FaDiscord,
};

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
  useTabKeys(SETTINGS_TABS.map((page) => page.key), activeTab, setActiveTab);

  // Live inline DOM filter: when searching, mount all tabs and show only matching rows/sections directly
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;

    const q = search.trim().toLowerCase();
    const allTagged = Array.from(root.querySelectorAll<HTMLElement>(".is-search-hidden"));
    allTagged.forEach((el) => el.classList.remove("is-search-hidden"));

    if (!q) {
      setMatchCount(null);
      return;
    }

    const terms = q.split(/\s+/).filter(Boolean);
    const rows = Array.from(root.querySelectorAll<HTMLElement>(".export-setting-block, .settings-row")).filter(
      (el) => !(el.classList.contains("settings-row") && el.closest(".export-setting-block"))
    );

    let visibleRows = 0;
    rows.forEach((row) => {
      const text = (row.textContent ?? "").toLowerCase();
      const matched = terms.every((term) => text.includes(term));
      row.classList.toggle("is-search-hidden", !matched);
      if (matched) visibleRows += 1;
    });

    const collapsibles = Array.from(root.querySelectorAll<HTMLElement>(".settings-collapsible"));
    collapsibles.forEach((sec) => {
      const secRows = rows.filter((r) => sec.contains(r));
      if (secRows.length === 0) {
        const text = (sec.textContent ?? "").toLowerCase();
        sec.classList.toggle("is-search-hidden", !terms.every((term) => text.includes(term)));
      } else {
        const hasVisible = secRows.some((r) => !r.classList.contains("is-search-hidden"));
        sec.classList.toggle("is-search-hidden", !hasVisible);
      }
    });

    const tabCards = Array.from(root.children) as HTMLElement[];
    tabCards.forEach((card) => {
      if (card.classList.contains("settings-search-no-results")) return;
      const cardRows = rows.filter((r) => card.contains(r));
      if (cardRows.length === 0) {
        const text = (card.textContent ?? "").toLowerCase();
        card.classList.toggle("is-search-hidden", !terms.every((term) => text.includes(term)));
      } else {
        const hasVisible = cardRows.some((r) => !r.classList.contains("is-search-hidden"));
        card.classList.toggle("is-search-hidden", !hasVisible);
      }
    });

    setMatchCount(visibleRows);
  }, [search, activeTab]);

  return (
    <div className="menu-page settings-page settings-split-layout">
      <aside className="settings-sidebar">
        <h2 className="settings-sidebar-title">{t("settingsPage.title")}</h2>

        <div className="settings-search-wrap">
          <div className="settings-search-input-box">
            <FaSearch className="settings-search-icon" aria-hidden="true" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("settingsPage.searchPlaceholder")}
              aria-label={t("settingsPage.searchAria")}
            />
            {search && (
              <button
                type="button"
                className="settings-search-clear"
                onClick={() => setSearch("")}
                aria-label={t("settingsPage.clearSearch")}
              >
                <FaTimes aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <nav className="settings-sidebar-nav" aria-label={t("settingsPage.title")}>
          {SETTINGS_TABS.map((page) => {
            const Icon = TAB_ICONS[page.key];
            const isActive = !isSearching && activeTab === page.key;
            return (
              <button
                key={page.key}
                type="button"
                className={`settings-sidebar-btn${isActive ? " active" : ""}`}
                data-getting-started={`settings-tab-${page.key}`}
                onClick={() => {
                  setSearch("");
                  setActiveTab(page.key);
                }}
              >
                <Icon className="settings-sidebar-icon" aria-hidden="true" />
                <span>{t(`settingsPage.tabs.${page.key}`)}</span>
              </button>
            );
          })}
        </nav>

        <div className="settings-sidebar-footer">
          <span className="settings-sidebar-version-label">AMVerge</span>
          <span className="settings-sidebar-version-num">v2.5</span>
        </div>
      </aside>

      <div className="settings-main-scroll">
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
  );
}
