import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { open as openUrl } from "@tauri-apps/plugin-shell";
import { FaKeyboard } from "react-icons/fa";
import { FaBars, FaCog, FaTimes, FaDiscord, FaGithub, FaSearch, FaWrench } from '../icons/animated';
import Tooltip from "../common/Tooltip";
import { openShortcutsModal } from "../common/ShortcutsModal";
import { useUIStateStore } from "../../stores/UIStore";
import { isEditableTarget, matchesShortcut } from "../../features/shortcuts/matcher";

/** dialogs that own escape themselves - the quick menu stays out of their way */
const BLOCKING_OVERLAYS =
  ".episode-modal-overlay, .crop-modal-overlay, .pxm-overlay, .startup-notification-overlay, .shortcuts-modal-overlay";

export default function QuickMenu() {
  const { t } = useTranslation("shell");
  const open = useUIStateStore((s) => s.quickMenuOpen);
  const setQuickMenuOpen = useUIStateStore((s) => s.setQuickMenuOpen);
  const openMenu = useUIStateStore((s) => s.openMenu);
  const openSettings = useUIStateStore((s) => s.openSettings);
  const openTools = useUIStateStore((s) => s.openTools);
  const setCommandPaletteOpen = useUIStateStore((s: any) => s.setCommandPaletteOpen);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const cards = [
    {
      id: "search",
      title: t("quickMenu.search.title"),
      desc: t("quickMenu.search.desc"),
      icon: FaSearch,
      run: () => setCommandPaletteOpen(true),
    },
    {
      id: "tools",
      title: t("quickMenu.tools.title"),
      desc: t("quickMenu.tools.desc"),
      icon: FaWrench,
      run: () => openTools(),
    },
    {
      id: "menu",
      title: t("quickMenu.menu.title"),
      desc: t("quickMenu.menu.desc"),
      icon: FaBars,
      run: () => openMenu(),
    },
    {
      id: "settings",
      title: t("quickMenu.settings.title"),
      desc: t("quickMenu.settings.desc"),
      icon: FaCog,
      run: () => openSettings(),
    },
  ];

  const choose = (index: number) => {
    setQuickMenuOpen(false);
    cards[index].run();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isQuickMenuKey = e.key === "Escape" || matchesShortcut(e, "global.quickMenu");
      if (!isQuickMenuKey) return;
      if (e.key !== "Escape" && isEditableTarget(e.target)) return;
      const { quickMenuOpen, settingsOpen, menuOpen, toolsOpen, commandPaletteOpen } =
        useUIStateStore.getState() as any;
      if (quickMenuOpen) {
        e.preventDefault();
        setQuickMenuOpen(false);
        return;
      }
      if (settingsOpen || menuOpen || toolsOpen || commandPaletteOpen || document.querySelector(BLOCKING_OVERLAYS)) {
        return;
      }
      if (e.key !== "Escape") e.preventDefault();
      setQuickMenuOpen(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [setQuickMenuOpen]);

  // each opening starts on the first card
  useEffect(() => {
    if (open) setSelectedIndex(0);
  }, [open]);

  // arrows move, enter opens, 1-3 open a card directly
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setSelectedIndex((prev) => (Math.max(prev, 0) + step + cards.length) % cards.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (selectedIndex >= 0) choose(selectedIndex);
      } else if (/^[1-9]$/.test(e.key) && Number(e.key) <= cards.length) {
        e.preventDefault();
        choose(Number(e.key) - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, selectedIndex]);

  if (!open) return null;

  return (
    <div
      className="quick-menu-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setQuickMenuOpen(false);
      }}
    >
      <div
        className="quick-menu-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("quickMenu.ariaLabel")}
      >
        <Tooltip content={t("common:close")}>
          <button
            type="button"
            className="app-modal-close"
            onClick={() => setQuickMenuOpen(false)}
            aria-label={t("common:close")}
          >
            <FaTimes aria-hidden="true" />
          </button>
        </Tooltip>

        <div className="quick-menu-hero">
          <h2 className="about-hero-title">{t("quickMenu.title")}</h2>
          <p className="about-hero-subtitle">
            {t("quickMenu.subtitle")}
          </p>
        </div>

        <div className="quick-menu-grid" onMouseLeave={() => setSelectedIndex(-1)}>
          {cards.map((card, index) => {
            const Icon = card.icon;
            return (
              <button
                key={card.id}
                type="button"
                className={`quick-menu-card${index === selectedIndex ? " is-selected" : ""}`}
                data-getting-started={card.title === "Settings" ? "quick-settings" : undefined}
                onMouseEnter={() => setSelectedIndex(index)}
                onClick={() => choose(index)}
              >
                <div className="quick-menu-card-icon">
                  <Icon aria-hidden="true" />
                </div>
                <div className="quick-menu-card-body">
                  <span className="quick-menu-card-title">{card.title}</span>
                  <span className="quick-menu-card-desc">{card.desc}</span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="quick-menu-footer" style={{ flexWrap: "wrap" }}>
          <button
            type="button"
            className="quick-menu-footer-btn shortcuts"
            style={{ flex: "1 0 100%" }}
            onClick={() => {
              setQuickMenuOpen(false);
              openShortcutsModal();
            }}
          >
            <FaKeyboard style={{ marginRight: 6, fontSize: "0.95rem" }} />
            Keyboard Shortcuts
          </button>
          <button
            type="button"
            className="quick-menu-footer-btn discord"
            onClick={() => {
              setQuickMenuOpen(false);
              void openUrl("https://discord.gg/bmXjTgsAaN");
            }}
          >
            <FaDiscord style={{ marginRight: 6, fontSize: "0.95rem" }} />
            Discord
          </button>
          <button
            type="button"
            className="quick-menu-footer-btn github"
            onClick={() => {
              setQuickMenuOpen(false);
              void openUrl("https://github.com/AMVerge-team/AMVerge");
            }}
          >
            <FaGithub style={{ marginRight: 6, fontSize: "0.95rem" }} />
            GitHub
          </button>
        </div>
      </div>
    </div>
  );
}
