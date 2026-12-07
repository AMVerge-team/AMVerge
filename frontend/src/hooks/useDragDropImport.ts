import { useEffect, useRef } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useUIStateStore } from "../stores/UIStore";
import { useScenepacksStore } from "../stores/scenepackStore";
import { addClipsToScenepack } from "../utils/scenepackAdd";
import { useSceneScoutStore } from "../stores/sceneScoutStore";
import { isVideoPath } from "../utils/videoExtensions";
import { useToolsStore } from "../stores/toolsStore";
import { ensureToolPack, isToolPackReady } from "../features/tools/runTool";
import { useToolsRunState } from "../features/processes/singleProcess";
import { useGeneralSettingsStore } from "../stores/settingsStore";
import {
  fileNameFromPath,
  isSupportedImagePath,
  SUPPORTED_IMAGE_LABEL,
} from "../features/sceneScout/referenceImage";
import { t } from "../i18n";

type UseDragDropImportProps = {
  handleImport: (file: string) => void | Promise<void>;
  handleBatchImport: (files: string[]) => void | Promise<void>;
  /** no detection: takes every dropped path, folders included */
  handlePlainImport: (paths: string[]) => void | Promise<void>;
};

export default function useDragDropImport({
  handleImport,
  handleBatchImport,
  handlePlainImport,
}: UseDragDropImportProps) {
  const lastExternalDropRef = useRef<{ path: string; ts: number } | null>(null);
  const setIsDragging = useUIStateStore((state) => state.setIsDragging);

  // use refs for handlers to avoid restarting the effect if they change
  const handlersRef = useRef({ handleImport, handleBatchImport, handlePlainImport });
  useEffect(() => {
    handlersRef.current = { handleImport, handleBatchImport, handlePlainImport };
  }, [handleImport, handleBatchImport, handlePlainImport]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    // a drop while another job runs still goes through: the import asks whether to stop it
    const unlistenPromise = getCurrentWebview().onDragDropEvent((event) => {
      const type = event.payload.type;

      if (type === "over") {
        const paths = (event.payload as { paths?: string[] }).paths;
        const hasPaths = Array.isArray(paths) && paths.length > 0;
        setIsDragging(hasPaths);
        return;
      }

      if (type === "drop") {
        setIsDragging(false);

        const paths = event.payload.paths;
        if (!paths || paths.length === 0) return;

        const now = Date.now();
        const last = lastExternalDropRef.current;

        if (last && last.path === paths[0] && now - last.ts < 500) return;

        lastExternalDropRef.current = { path: paths[0], ts: now };

        const scout = useSceneScoutStore.getState();
        const page = useUIStateStore.getState().activePage;

        // Scene Scout search accepts dropped reference images directly without leaving the page.
        if (page === "sceneScout" && scout.mode === "search") {
          const imagePath = paths.find(isSupportedImagePath);
          if (imagePath) {
            scout.setQueryImage({ path: imagePath, name: fileNameFromPath(imagePath) });
            return;
          }
          if (paths.every((p) => !isVideoPath(p))) {
            scout.setSearchError(t("scout:searchField.unsupportedImage", { formats: SUPPORTED_IMAGE_LABEL }));
            return;
          }
        }

        const videoFiles = paths.filter(isVideoPath);
        // only no detection takes folders; every other method still needs a video file
        const plainMode = useGeneralSettingsStore.getState().sceneDetectionMethod === "none";

        if (videoFiles.length === 0 && !plainMode) return;

        // an open tools modal takes the first dropped video as its clip
        if (useUIStateStore.getState().toolsOpen) {
          if (videoFiles.length === 0) return;
          const kind = useToolsStore.getState().kind;
          if (!isToolPackReady(kind)) {
            void ensureToolPack(kind);
            return;
          }
          if (!useToolsRunState.getState().running) {
            const path = videoFiles[0];
            useToolsStore.getState().setSource({ path, label: path.split(/[/\\]/).pop() ?? path });
          }
          return;
        }

        // the flow tab takes a dropped video as the clip to continue, same as its import button
        if (page === "sceneScout" && scout.mode === "flow") {
          if (videoFiles.length === 0) return;
          const path = videoFiles[0];
          void scout.startFlowSearch({ path, label: path.split(/[/\\]/).pop() ?? path });
          return;
        }
        // an open scenepack accepts dropped video files directly without leaving the page
        const openedPackId = useScenepacksStore.getState().openedScenepackId;
        if (page === "scenepacks" && openedPackId && videoFiles.length > 0) {
          const droppedClips = videoFiles.map((path, i) => ({
            id: `drop_${Date.now()}_${i}`,
            src: path,
            originalPath: path,
            clipPath: path,
            thumbnail: "",
            originalName: path.split(/[/\\]/).pop() ?? path,
            sceneIndex: i,
          }));
          addClipsToScenepack(droppedClips, openedPackId, null);
          return;
        }
        // anywhere else it is a library import, shown in the library rather than another page's grid
        if (page !== "home") useUIStateStore.getState().setActivePage("home");

        if (plainMode) {
          void Promise.resolve(handlersRef.current.handlePlainImport(paths)).catch((error) => {
            console.error("[import][drag-drop] plain import failed", {
              paths: paths.length,
              error,
              message: error instanceof Error ? error.message : String(error),
            });
          });
        } else if (videoFiles.length === 1) {
          void Promise.resolve(handlersRef.current.handleImport(videoFiles[0])).catch((error) => {
            console.error("[import][drag-drop] single import failed", {
              file: videoFiles[0],
              error,
              message: error instanceof Error ? error.message : String(error),
            });
          });
        } else {
          void Promise.resolve(handlersRef.current.handleBatchImport(videoFiles)).catch((error) => {
            console.error("[import][drag-drop] batch import failed", {
              files: videoFiles.length,
              firstFile: videoFiles[0],
              error,
              message: error instanceof Error ? error.message : String(error),
            });
          });
        }

        return;
      }

      setIsDragging(false);
    });

    void unlistenPromise.then((stop) => {
      if (disposed) {
        stop();
        return;
      }

      unlisten = stop;
    });

    return () => {
      disposed = true;
      setIsDragging(false);

      if (unlisten) {
        unlisten();
        return;
      }

      void unlistenPromise.then((stop) => stop());
    };
  }, [setIsDragging]);
}