import { useTranslation } from "react-i18next";
import About from "../components/menu/About";
import Console from "../components/menu/Console";
import PatchNotes from "../components/menu/PatchNotes";
import Credits from "../components/menu/Credits";
import BugReport from "../components/menu/BugReport";
import Resources from "../components/menu/Resources";
import { useTabKeys } from "../components/common/useTabKeys";
import { MENU_TABS, type MenuTabId } from "../features/navigation/registry";
import { useUIStateStore } from "../stores/UIStore";

export default function Menu() {
  const { t } = useTranslation("shell");
  const activePage = useUIStateStore((s) => s.menuTab);
  const setActivePage = useUIStateStore((s) => s.setMenuTab);
  useTabKeys(
    MENU_TABS.map((page) => page.key),
    activePage,
    (key) => setActivePage(key as MenuTabId)
  );

  return (
    <div className="menu-page">
      <div className="menu-header">
        <div className="menu-nav">
          {MENU_TABS.map((page) => {
            const Icon = page.icon;
            const isActive = activePage === page.key;
            return (
              <button
                key={page.key}
                className={`menu-nav-btn${isActive ? " active" : ""}`}
                onClick={() => setActivePage(page.key)}
              >
                <Icon className="menu-nav-icon" />
                <span>{t(`menuPage.tabs.${page.key}`)}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="menu-content">
        <div className="menu-section">
          {activePage === "about" && <About />}
          {activePage === "console" && <Console />}
          {activePage === "logs" && <PatchNotes />}
          {activePage === "credits" && <Credits />}
          {activePage === "resources" && <Resources />}
          {activePage === "bugreport" && <BugReport />}
        </div>
      </div>
    </div>
  );
}