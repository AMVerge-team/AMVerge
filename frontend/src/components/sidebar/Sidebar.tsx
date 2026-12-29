// root sidebar container. composes sidebarnav, conditionally renders episodepanel or scenepackspanel
import SidebarNav from "./SidebarNav";
import EpisodePanel from "./episodePanel/EpisodePanel";
import { ScenepacksPanel } from "./scenepacks/ScenepacksPanel";
import SceneScoutPanel from "../sceneScout/SceneScoutPanel";
import EventsPanel from "./events/EventsPanel";
import { useUIStateStore } from "../../stores/UIStore";

export default function Sidebar() {
  const activePage = useUIStateStore((s) => s.activePage);
  const panelPage = useUIStateStore((s) => s.panelPage);

  return (
    <div className="sidebar-container">
      <SidebarNav />
      {activePage === "events" ? (
        <EventsPanel />
      ) : panelPage === "scenepacks" ? (
        <ScenepacksPanel />
      ) : panelPage === "sceneScout" ? (
        <SceneScoutPanel />
      ) : (
        <EpisodePanel />
      )}
    </div>
  );
}