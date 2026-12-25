import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import GridPageLayout from "../components/layout/GridPageLayout";
import ScenepacksTour from "../components/sidebar/scenepacks/ScenepacksTour";
import ClipsContainer from "../components/clipsGrid/ClipsContainer";
import ScenepacksGallery from "../components/sidebar/scenepacks/ScenepacksGallery";
import { ScenepackEmptyDropZone, ScenepackHeader } from "../components/sidebar/scenepacks/ScenepackHeader";
import { formatPackDuration } from "../components/sidebar/scenepacks/ScenepacksHero";
import { useAppStateStore } from "../stores/appStore";
import { useEpisodePanelRuntimeStore } from "../stores/episodeStore";
import { useScenepacksStore } from "../stores/scenepackStore";
import { useScenepackPendingStore } from "../stores/scenepackPendingStore";
import { selectOverlayOpen, useUIStateStore } from "../stores/UIStore";
import type { ClipItem } from "../types/domain";

function scenepackClipToClipItem(
  spId: string,
  clip: { episodeId: string; sceneIndex: number; input: string; originalPath?: string; startSec?: number; endSec?: number; clipPath?: string; thumbnail: string; sourceKind?: "video" | "webp" },
  index: number
): ClipItem {
  return {
    id: `${spId}_${index}`,
    src: clip.input,
    originalPath: clip.originalPath,
    thumbnail: clip.thumbnail,
    sceneIndex: index,
    startSec: clip.startSec,
    endSec: clip.endSec,
    clipPath: clip.clipPath,
    originalName: `Scene ${clip.sceneIndex}`,
    episodeId: clip.episodeId,
    sourceKind: clip.sourceKind,
  };
}

export default function ScenepacksPage() {
  const { t } = useTranslation("shell");
  const overlayOpen = useUIStateStore(selectOverlayOpen);
  const scenepacksTourSeen = useUIStateStore((s) => Boolean(s.toursSeen.scenepacks));
  const openedScenepackId = useScenepacksStore((s) => s.openedScenepackId);
  const scenepacks = useScenepacksStore((s) => s.scenepacks);
  const openedScenepack = useMemo(
    () => scenepacks.find((sp) => sp.id === openedScenepackId) ?? null,
    [scenepacks, openedScenepackId]
  );

  const prevClipsRef = useRef<ClipItem[] | null>(null);
  const prevVideoPathRef = useRef<string | null>(null);
  const prevImportTokenRef = useRef<string | null>(null);
  const openedEpisodeAtMountRef = useRef<string | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      const s = useAppStateStore.getState();
      prevClipsRef.current = s.clips;
      prevVideoPathRef.current = s.importedVideoPath;
      prevImportTokenRef.current = s.importToken;
      openedEpisodeAtMountRef.current = useEpisodePanelRuntimeStore.getState().openedEpisodeId;
      mountedRef.current = true;
    }

    return () => {
      // jumping to a library episode via "show in episode" owns the home grid
      if (useUIStateStore.getState().pendingEpisodeJump) return;
      const s = useAppStateStore.getState();
      // an active/live import (e.g. drag-drop or command palette) owns the home grid
      if (s.activeOperation === "import" || s.liveImportEpisodeIds.length > 0) return;

      const { openedEpisodeId, episodes } = useEpisodePanelRuntimeStore.getState();
      // another episode was opened while leaving this page (e.g. command palette) — don't clobber it
      if (openedEpisodeId !== openedEpisodeAtMountRef.current) return;

      const openedEp = openedEpisodeId ? episodes.find((e) => e.id === openedEpisodeId) : null;
      if (openedEp) {
        s.setClips(openedEp.clips);
        s.setImportedVideoPath(openedEp.videoPath);
        s.setImportToken(`${openedEp.id}:${openedEp.importedAt ?? 0}`);
      } else if (openedEpisodeAtMountRef.current === null) {
        s.setClips(prevClipsRef.current ?? []);
        s.setImportedVideoPath(prevVideoPathRef.current);
        s.setImportToken(prevImportTokenRef.current || Date.now().toString());
      } else {
        // the episode that was open when we entered this page has since been deleted
        s.setClips([]);
        s.setImportedVideoPath(null);
        s.setImportToken(Date.now().toString());
      }
      s.setFocusedClip(null);
      s.setFocusedClipId(null);
      // restore the opened episode's saved selection when returning to home
      const saved = openedEpisodeId ? s.selectedClipsByEpisode[openedEpisodeId] : undefined;
      if (openedEp && saved && saved.length > 0) {
        const validIds = new Set(openedEp.clips.map((c) => c.id));
        useAppStateStore.setState({
          selectedClips: new Set(saved.filter((id) => validIds.has(id))),
        });
      } else {
        useAppStateStore.setState({ selectedClips: new Set() });
      }
    };
  }, []);

  useEffect(() => {
    const store = useAppStateStore.getState();
    const sp = useScenepacksStore.getState().scenepacks.find((s) => s.id === openedScenepackId);
    store.setClips(sp ? sp.clips.map((c, i) => scenepackClipToClipItem(sp.id, c, i)) : []);
    store.setImportedVideoPath(null);
    store.setImportToken(Date.now().toString());
    // a new pack starts with a clean selection
    store.setSelectedClips(new Set());
    store.setFocusedClip(null);
    store.setFocusedClipId(null);
  }, [openedScenepackId]);

  // clips still being cut into this pack, drawn from their episode copy until the cli produces their file
  const pending = useScenepackPendingStore((s) => s.pending);
  const pendingClips = useMemo<ClipItem[]>(() => {
    if (!openedScenepackId) return [];
    return pending
      .filter((p) => p.scenepackId === openedScenepackId)
      .map((p) => ({
        ...p.source,
        id: `pending_${p.key}`,
        originalName: p.error ? t("scenepacksPage.failed", { error: p.error }) : "Adding...",
        pendingProgress: p.progress,
      }));
  }, [pending, openedScenepackId, t]);

  useEffect(() => {
    if (!openedScenepack) return;
    const clips = openedScenepack.clips.map((c, i) =>
      scenepackClipToClipItem(openedScenepack.id, c, i)
    );
    useAppStateStore.getState().setClips([...clips, ...pendingClips]);
  }, [openedScenepack, pendingClips]);

  const isPackEmpty = Boolean(openedScenepack && openedScenepack.clips.length === 0 && pendingClips.length === 0);

  const infoText = useMemo(() => {
    if (!openedScenepack) return undefined;
    const count = openedScenepack.clips.length;
    const dur = formatPackDuration(openedScenepack.clips);
    const label = `${count} ${count === 1 ? "clip" : "clips"}`;
    return dur ? `${openedScenepack.name} · ${label} · ${dur}` : `${openedScenepack.name} · ${label}`;
  }, [openedScenepack]);

  const leftContent = !openedScenepack ? (
    <ScenepacksGallery />
  ) : (
    <div className="sp-open-workspace">
      <ScenepackHeader pack={openedScenepack} />
      <div className="sp-open-body">
        {isPackEmpty ? <ScenepackEmptyDropZone pack={openedScenepack} /> : <ClipsContainer active={!overlayOpen} />}
      </div>
    </div>
  );

  return (
    <>
      <GridPageLayout
        active={!overlayOpen}
        showImportControls={false}
        showToolbar={Boolean(openedScenepack)}
        left={leftContent}
        infoText={infoText}
      />
      {!scenepacksTourSeen && !overlayOpen && <ScenepacksTour />}
    </>
  );
}
