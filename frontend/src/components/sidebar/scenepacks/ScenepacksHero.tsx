import { useMemo } from "react";
import { FaFilm, FaLayerGroup, FaPlus } from "react-icons/fa";
import { SceneScoutIcon } from "../../icons/animated";

import { useScenepacksStore } from "../../../stores/scenepackStore";
import { useUIStateStore } from "../../../stores/UIStore";
import type { ScenepackClip } from "../../../types/domain";

export function formatPackDuration(clips: ScenepackClip[]): string {
  const totalSec = clips.reduce((acc, c) => {
    if (c.startSec !== undefined && c.endSec !== undefined && c.endSec > c.startSec) {
      return acc + (c.endSec - c.startSec);
    }
    return acc;
  }, 0);
  if (totalSec <= 0) return "";
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** Actionable empty / home state for Scenepacks, mirroring Scene Scout's progressive hero */
export function ScenepacksHero() {
  const scenepacks = useScenepacksStore((s) => s.scenepacks);
  const openedScenepackId = useScenepacksStore((s) => s.openedScenepackId);
  const setOpenedScenepackId = useScenepacksStore((s) => s.setOpenedScenepackId);
  const setSelectedScenepackId = useScenepacksStore((s) => s.setSelectedScenepackId);
  const setActivePage = useUIStateStore((s) => s.setActivePage);

  const openedPack = useMemo(
    () => scenepacks.find((sp) => sp.id === openedScenepackId) ?? null,
    [scenepacks, openedScenepackId]
  );

  const recentPacks = useMemo(
    () => [...scenepacks].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0, 6),
    [scenepacks]
  );

  const openPack = (id: string) => {
    setSelectedScenepackId(id);
    setOpenedScenepackId(id);
  };

  const triggerCreateModal = () => {
    window.dispatchEvent(new CustomEvent("amverge:create-scenepack"));
  };

  if (openedPack) {
    return (
      <div className="scenepacks-hero">
        <div className="scenepacks-hero-card">
          <div className="scenepacks-hero-icon">
            <FaLayerGroup aria-hidden="true" />
          </div>
          <h2 className="scenepacks-hero-title">{openedPack.name} is empty</h2>
          <p className="scenepacks-hero-sub">
            Right-click any clip in <b>Library</b> or <b>Scene Scout</b> and choose <b>Add to Scenepack</b> to collect
            scenes here.
          </p>
          <div className="scenepacks-hero-actions">
            <button type="button" className="episode-modal-btn primary" onClick={() => setActivePage("home")}>
              <FaFilm aria-hidden="true" /> Go to Library
            </button>
            <button type="button" className="episode-modal-btn" onClick={() => setActivePage("sceneScout")}>
              <SceneScoutIcon aria-hidden="true" /> Open Scene Scout
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="scenepacks-hero">
      <div className="scenepacks-hero-card">
        <div className="scenepacks-hero-icon">
          <FaLayerGroup aria-hidden="true" />
        </div>
        <h2 className="scenepacks-hero-title">Scenepacks</h2>
        <p className="scenepacks-hero-sub">
          Group your favorite scenes across episodes into reusable packs, reorder them, and export together.
        </p>

        <div className="scenepacks-hero-actions">
          <button
            type="button"
            className="episode-modal-btn primary"
            data-scenepacks-tour="hero-create-btn"
            onClick={triggerCreateModal}
          >
            <FaPlus aria-hidden="true" /> Create Scenepack
          </button>
        </div>

        {recentPacks.length > 0 && (
          <div className="scenepacks-hero-recent">
            <span className="scenepacks-hero-recent-label">Quick open</span>
            <div className="scenepacks-hero-grid">
              {recentPacks.map((pack) => {
                const dur = formatPackDuration(pack.clips);
                return (
                  <button
                    key={pack.id}
                    type="button"
                    className="scenepacks-hero-pack-btn"
                    onClick={() => openPack(pack.id)}
                  >
                    <span className="scenepacks-hero-pack-name">{pack.name}</span>
                    <span className="scenepacks-hero-pack-meta">
                      {pack.clips.length} {pack.clips.length === 1 ? "clip" : "clips"}
                      {dur ? ` · ${dur}` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default ScenepacksHero;
