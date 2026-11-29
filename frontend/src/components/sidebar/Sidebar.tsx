// root sidebar container. composes sidebarnav, conditionally renders episodepanel or scenepackspanel
import SidebarNav from "./SidebarNav";
import EpisodePanel from "./episodePanel/EpisodePanel";
import { ScenepacksPanel } from "./scenepacks/ScenepacksPanel";
import SceneScoutPanel from "../sceneScout/SceneScoutPanel";
import { useUIStateStore } from "../../stores/UIStore";

export default function Sidebar() {
  // panelpage, not activepage: events has no panel and leaves the open one in place
  const panelPage = useUIStateStore((s) => s.panelPage);

  return (
    <div className="sidebar-container">
      <SidebarNav />
      {panelPage === "scenepacks" ? (
        <ScenepacksPanel />
      ) : panelPage === "sceneScout" ? (
        <SceneScoutPanel />
      ) : (
        <EpisodePanel />
      )}
    </div>
  );
}