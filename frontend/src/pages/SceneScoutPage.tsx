import { useEffect, useMemo, useRef, type ReactNode } from "react";
import MainLayout from "../MainLayout";
import SceneScoutToolbar from "../components/sceneScout/SceneScoutToolbar";
import SceneScoutHero from "../components/sceneScout/SceneScoutHero";
import { SceneScoutSearchView } from "../components/sceneScout/SceneScoutSearchView";
import { SceneScoutFlowToolbar } from "../components/sceneScout/flow/SceneScoutFlowToolbar";
import { SceneScoutFlowView } from "../components/sceneScout/flow/SceneScoutFlowView";
import { MissingEpisodePrompt } from "../components/sceneScout/MissingEpisodePrompt";
import { UpgradeDatabaseModal } from "../components/sceneScout/UpgradeDatabaseModal";
import { SceneScoutTour } from "../components/sceneScout/SceneScoutTour";
import { useAiDepsStore } from "../stores/aiDepsStore";
import { useAppStateStore } from "../stores/appStore";
import { useEpisodePanelRuntimeStore } from "../stores/episodeStore";
import { linkLibraryClips } from "../features/sceneScout/library";
import { useSceneScoutStore } from "../stores/sceneScoutStore";
import { selectOverlayOpen, useUIStateStore } from "../stores/UIStore";
import { hitToClipItem } from "../features/sceneScout/hitToClip";
import { useScoutThumbnailQueue } from "../features/sceneScout/useScoutThumbnailQueue";
import { useScoutPreviewPrefetch } from "../features/sceneScout/useScoutPreviewPrefetch";

export default function SceneScoutPage() {
  const overlayOpen = useUIStateStore(selectOverlayOpen);

  const mode = useSceneScoutStore((s) => s.mode);
  const searchResults = useSceneScoutStore((s) => s.results);
  const flowResults = useSceneScoutStore((s) => s.flowResults);
  const results = mode === "flow" ? flowResults : searchResults;
  const refreshStatus = useSceneScoutStore((s) => s.refreshStatus);
  const heroDismissed = useSceneScoutStore((s) => s.heroDismissed);
  const tourSeen = useUIStateStore((s) => s.sceneScoutTourSeen);
  const aiInstallOpen = useAiDepsStore((s) => s.open || Boolean(s.conflict));

  useScoutThumbnailQueue();

  // the grid is shared with home, so its clips are restored on the way out
  const prevClipsRef = useRef<ReturnType<typeof useAppStateStore.getState>["clips"] | null>(null);
  const prevVideoPathRef = useRef<string | null>(null);
  const prevImportTokenRef = useRef<string | null>(null);
  const openedEpisodeAtMountRef = useRef<string | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      const state = useAppStateStore.getState();
      prevClipsRef.current = state.clips;
      prevVideoPathRef.current = state.importedVideoPath;
      prevImportTokenRef.current = state.importToken;
      openedEpisodeAtMountRef.current = useEpisodePanelRuntimeStore.getState().openedEpisodeId;
      mountedRef.current = true;
    }

    return () => {
      const releaseOwner = () => {
        if (useAppStateStore.getState().clipsOwnerPage === "sceneScout") {
          useAppStateStore.getState().setClipsOwnerPage("home");
        }
      };
      // jumping to a library episode via "show in episode" owns the home grid
      if (useUIStateStore.getState().pendingEpisodeJump) {
        releaseOwner();
        return;
      }
      const state = useAppStateStore.getState();
      // an active/live import (e.g. drag-drop or command palette) owns the home grid
      if (state.activeOperation === "import" || state.liveImportEpisodeIds.length > 0) {
        releaseOwner();
        return;
      }

      const { openedEpisodeId, episodes } = useEpisodePanelRuntimeStore.getState();
      // another episode was opened while leaving this page (e.g. command palette) — don't clobber it;
      // if episode storage was cleared (openedEpisodeId === null), fall through so foreign scout clips are cleared
      if (openedEpisodeId !== null && openedEpisodeId !== openedEpisodeAtMountRef.current) {
        releaseOwner();
        return;
      }

      const openedEp = openedEpisodeId ? episodes.find((e) => e.id === openedEpisodeId) : null;
      const nextClips = openedEp
        ? openedEp.clips
        : openedEpisodeAtMountRef.current === null
          ? (prevClipsRef.current ?? [])
          : [];
      const nextVideoPath = openedEp
        ? openedEp.videoPath
        : openedEpisodeAtMountRef.current === null
          ? prevVideoPathRef.current
          : null;
      const nextImportToken = openedEp
        ? `${openedEp.id}:${openedEp.importedAt ?? 0}`
        : openedEpisodeAtMountRef.current === null
          ? (prevImportTokenRef.current || Date.now().toString())
          : Date.now().toString();
      // restore the opened episode's saved selection when returning to home
      const saved = openedEpisodeId ? state.selectedClipsByEpisode[openedEpisodeId] : undefined;
      const validIds = openedEp ? new Set(openedEp.clips.map((c) => c.id)) : null;
      const nextSelected =
        openedEp && saved && saved.length > 0 && validIds
          ? new Set(saved.filter((id) => validIds.has(id)))
          : new Set<string>();

      useAppStateStore.setState({
        clips: nextClips,
        importedVideoPath: nextVideoPath,
        importToken: nextImportToken,
        clipsOwnerPage: "home",
        focusedClip: null,
        focusedClipId: null,
        selectedClips: nextSelected,
      });
    };
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // hits play their library clip when one is cut; read once here, later cuts are patched in below
  const clips = useMemo(() => linkLibraryClips(results.map(hitToClipItem)), [results]);
  useScoutPreviewPrefetch(clips);

  // a background cut finishing swaps its tile to the clip in place, without resetting the grid
  useEffect(
    () =>
      useEpisodePanelRuntimeStore.subscribe((state, prev) => {
        if (state.episodes === prev.episodes) return;
        const current = useAppStateStore.getState().clips;
        const linked = linkLibraryClips(current, state.episodes);
        if (linked !== current) useAppStateStore.setState({ clips: linked });
      }),
    []
  );

  useEffect(() => {
    // claim shared clip store atomically so Home never paints or queues scout clips across page switches
    useAppStateStore.setState({
      clipsOwnerPage: "sceneScout",
      clips,
      importedVideoPath: null,
      importToken: Date.now().toString(),
      selectedClips: new Set(),
      focusedClip: null,
      focusedClipId: null,
    });
  }, [clips]);

  // both tabs show the centered layout until the session's first search or flow
  const firstVisit = !heroDismissed;

  // an empty toolbar row keeps the preview pane at home's height on the first-visit layout
  let toolbar: ReactNode = <div className="clips-import grid-toolbar" aria-hidden="true" />;
  let left: ReactNode;
  if (firstVisit) left = <SceneScoutHero />;
  else if (mode === "flow") {
    toolbar = <SceneScoutFlowToolbar />;
    left = <SceneScoutFlowView />;
  } else {
    toolbar = <SceneScoutToolbar />;
    left = <SceneScoutSearchView />;
  }

  return (
    <>
      {toolbar}

      <div className="main-layout-wrapper">
        <MainLayout active={!overlayOpen} left={left} />

        <div className="info-bar" />
      </div>

      <MissingEpisodePrompt />
      <UpgradeDatabaseModal />
      {!tourSeen && !overlayOpen && !aiInstallOpen && <SceneScoutTour />}
    </>
  );
}
