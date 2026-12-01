import { t } from "../i18n";
import { useScenepacksStore } from "../stores/scenepackStore";
import { useScenepackPendingStore } from "../stores/scenepackPendingStore";
import { materializeClipsForScenepack } from "./scenepackMaterialize";
import type { ClipItem } from "../types/domain";

/** adds clips to a pack in the background */
export function addClipsToScenepack(
  clips: ClipItem[],
  scenepackId: string,
  episodeId: string | null
): void {
  if (clips.length === 0) return;

  const pendingStore = useScenepackPendingStore.getState();
  const entries = clips.map((clip) => ({
    key: `${scenepackId}:${clip.id}:${crypto.randomUUID()}`,
    scenepackId,
    source: clip,
    error: null,
    progress: null,
  }));
  const keys = entries.map((e) => e.key);
  pendingStore.addPending(entries);

  void (async () => {
    try {
      const { clips: materialized, failedCount } = await materializeClipsForScenepack(
        clips,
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

      const addClip = useScenepacksStore.getState().addClipToScenepack;
      for (const clip of materialized) addClip(scenepackId, clip);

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
  })();
}
