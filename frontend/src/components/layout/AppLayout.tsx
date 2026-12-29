import React from "react";
import { useTranslation } from "react-i18next";
import Sidebar from "../sidebar/Sidebar";
import Navbar from "./Navbar";
import { convertFileSrc } from "@tauri-apps/api/core";
import { isVideoBackgroundPath, useThemeSettingsStore } from "../../stores/settingsStore";
import { useViewportAlignedDivider } from "../../hooks/useViewportAlignedDivider";
import { useUIStateStore } from "../../stores/UIStore";
import { samePath, useSceneScoutStore } from "../../stores/sceneScoutStore";
import { resolveQueueDropTarget } from "../../features/sceneScout/queueDragDrop";

export interface AppLayoutProps {
  windowWrapperRef: React.RefObject<HTMLDivElement | null>;
  sidebarEnabled: boolean;
  navbarProps: React.ComponentProps<typeof Navbar>;
  dividerProps: {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
    sidebarWidthPx: number;
  };
  children: React.ReactNode;
  loadingOverlay?: React.ReactNode;
  isDragging: boolean;
}

export default function AppLayout({
  windowWrapperRef,
  sidebarEnabled,
  navbarProps,
  dividerProps,
  children,
  loadingOverlay,
  isDragging,
}: AppLayoutProps) {
  const { t } = useTranslation("shell");
  const backgroundMediaPath = useThemeSettingsStore((s) => s.backgroundImagePath);
  // tools lights up its own drop zone, and the queue modal renders its own inline target
  const toolsOpen = useUIStateStore((s) => s.toolsOpen);
  const activePage = useUIStateStore((s) => s.activePage);
  const queueModalOpen = useSceneScoutStore((s) => s.queueModalOpen);
  const queueActiveTab = useSceneScoutStore((s) => s.queueActiveTab);
  const scoutMode = useSceneScoutStore((s) => s.mode);
  const dragHoverDatabase = useSceneScoutStore((s) => s.dragHoverDatabase);
  const dragDropPreview = useSceneScoutStore((s) => s.dragDropPreview);
  const scoutDatabases = useSceneScoutStore((s) => s.databases);
  const scoutDisplayNames = useSceneScoutStore((s) => s.displayNames);
  const highlightedDatabases = useSceneScoutStore((s) => s.highlightedDatabases);
  const openedDatabase = useSceneScoutStore((s) => s.openedDatabase);
  const selectedDatabases = useSceneScoutStore((s) => s.selectedDatabases);

  const dropOverlay = React.useMemo(() => {
    if (activePage !== "sceneScout") {
      return { title: t("layout.dropFiles"), sub: null as string | null };
    }
    if (dragDropPreview && dragDropPreview.dbCount > 0) {
      if (dragDropPreview.otherCount > 0) {
        return {
          title: t("layout.dropScoutImportAndQueue", { count: dragDropPreview.dbCount }),
          sub: null as string | null,
        };
      }
      if (dragDropPreview.dbCount > 1) {
        return {
          title: t("layout.dropScoutImportMany", { count: dragDropPreview.dbCount }),
          sub: null as string | null,
        };
      }
      return { title: t("layout.dropScoutImport"), sub: null as string | null };
    }
    const targetPath = resolveQueueDropTarget(
      {
        databases: scoutDatabases,
        queueModalOpen,
        queueActiveTab,
        highlightedDatabases,
        openedDatabase,
        selectedDatabases,
      },
      dragHoverDatabase
    );
    if (!targetPath) {
      return scoutMode === "flow"
        ? { title: t("layout.dropScoutFlowCreate"), sub: null as string | null }
        : { title: t("layout.dropScoutCreate"), sub: t("layout.dropScoutQueueSub") };
    }
    const dbMeta = scoutDatabases.find((d) => samePath(d.path, targetPath));
    const name = scoutDisplayNames[targetPath] ?? dbMeta?.name ?? targetPath.split(/[/\\]/).pop() ?? targetPath;
    if (dragHoverDatabase) {
      return { title: t("layout.dropScoutQueue", { name }), sub: null as string | null };
    }
    if (scoutMode === "flow") {
      return { title: t("layout.dropScoutFlow", { name }), sub: null as string | null };
    }
    return { title: t("layout.dropScoutQueue", { name }), sub: t("layout.dropScoutQueueSub") };
  }, [
    activePage,
    dragDropPreview,
    dragHoverDatabase,
    highlightedDatabases,
    openedDatabase,
    queueActiveTab,
    queueModalOpen,
    scoutDatabases,
    scoutDisplayNames,
    scoutMode,
    selectedDatabases,
    t,
  ]);
  const alignDivider = useViewportAlignedDivider();
  const backgroundVideoSrc = React.useMemo(() => {
    if (!backgroundMediaPath || !isVideoBackgroundPath(backgroundMediaPath)) {
      return null;
    }

    const [cleanPath, query] = backgroundMediaPath.split("?");
    const src = convertFileSrc(cleanPath);
    return query ? `${src}?${query}` : src;
  }, [backgroundMediaPath]);

  return (
    <main className="app-root">
      {backgroundVideoSrc && (
        <video
          className="app-bg-video"
          src={backgroundVideoSrc}
          autoPlay
          muted
          loop
          playsInline
        />
      )}
      {loadingOverlay}
      {isDragging && !toolsOpen && !queueModalOpen && (
        <div className="dragging-overlay">
          <h1>{dropOverlay.title}</h1>
          {dropOverlay.sub && <p className="dragging-overlay-sub">{dropOverlay.sub}</p>}
        </div>
      )}
      <div
        className="window-wrapper"
        ref={windowWrapperRef}
        style={{
          ["--amverge-sidebar-width" as any]: `${dividerProps.sidebarWidthPx}px`,
        }}
      >
        <Navbar {...navbarProps} />
        {/* One window-body for both states. Two sibling branches meant toggling
            the sidebar unmounted one subtree and mounted the other, remounting
            the whole page - the grid rebuilt every tile and replayed its
            entrance animation. Keeping content-wrapper in a fixed slot lets
            React reconcile it in place, so only the sidebar comes and goes. */}
        <div className="window-body">
          {sidebarEnabled ? <Sidebar /> : null}
          {/* stays when the sidebar is folded, parked at the left edge to drag it back out */}
          <div
            ref={alignDivider}
            className="divider sidebar-splitter"
            onPointerDown={dividerProps.onPointerDown}
            role="separator"
            aria-orientation="vertical"
            aria-label={t("layout.resizeSidebar")}
            tabIndex={-1}
          />
          <div className="content-wrapper">
            {children}
          </div>
        </div>
      </div>
    </main>
  );
}
