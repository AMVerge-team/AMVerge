import { t } from "../i18n";
import { useScenepacksStore } from "../stores/scenepackStore";
import { useScenepackPendingStore } from "../stores/scenepackPendingStore";
import { materializeClipsForScenepack } from "./scenepackMaterialize";
import type { ClipItem } from "../types/domain";

/** FIFO queue so multiple packs with uncut clips materialize one CLI job at a time */
let materializeQueue: Promise<void> = Promise.resolve();

function enqueueMaterialize(task: () => Promise<void>): void {
  materializeQueue = materializeQueue.then(task, task);
}

/** adds clips to a pack; already-cut library clips are added immediately without re-cutting */
export function addClipsToScenepack(
  clips: ClipItem[],
  scenepackId: string,
  episodeId: string | null
): void {
  if (clips.length === 0) return;

  const readyClips: ClipItem[] = [];
  const needsMaterialize: ClipItem[] = [];

  for (const clip of clips) {
    if (clip.clipPath && clip.clipMode !== "failed") {
      readyClips.push(clip);
    } else {
      needsMaterialize.push(clip);
    }
  }

  // Library clips that already exist on disk are added immediately in one batch without spawning the CLI
  if (readyClips.length > 0) {
    useScenepacksStore.getState().addClipsToScenepack(
      scenepackId,
      readyClips.map((clip) => ({
        episodeId: clip.episodeId ?? episodeId ?? "",
        sceneIndex: clip.sceneIndex ?? 0,
        input: clip.src,
        originalPath: clip.originalPath,
        startSec: clip.startSec,
        endSec: clip.endSec,
        clipPath: clip.clipPath,
        thumbnail: clip.thumbnail,
        sourceKind: "video",
      }))
    );
  }

  if (needsMaterialize.length === 0) return;

  const pendingStore = useScenepackPendingStore.getState();
  const entries = needsMaterialize.map((clip) => ({
    key: `${scenepackId}:${clip.id}:${crypto.randomUUID()}`,
    scenepackId,
    source: clip,
    error: null,
    progress: null,
  }));
  const keys = entries.map((e) => e.key);
  pendingStore.addPending(entries);

  enqueueMaterialize(async () => {
    try {
      const { clips: materialized, failedCount } = await materializeClipsForScenepack(
        needsMaterialize,
        scenepackId,
        episodeId,
        (percent) => {
          useScenepackPendingStore
            .getState()
            .setPendingProgress(keys, Math.max(0, Math.min(100, percent)));
        }
      );

      if (materialized.length === 0) {
        useScenepackPendingStore
          .getState()
          .failPending(keys, failedCount > 0 ? t("jobs:scenepack.cutFailed") : t("jobs:scenepack.nothingToAdd"));
        return;
      }

      useScenepacksStore.getState().addClipsToScenepack(scenepackId, materialized);

      // only returned clips resolve; the rest keep their placeholder and reason
      const resolvedKeys = keys.slice(0, materialized.length);
      useScenepackPendingStore.getState().resolvePending(resolvedKeys);
      if (failedCount > 0) {
        useScenepackPendingStore
          .getState()
          .failPending(keys.slice(materialized.length), t("jobs:scenepack.cutFailed"));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("Failed to add clips to Scenepack:", err);
      useScenepackPendingStore.getState().failPending(keys, message);
    }
  });
}
