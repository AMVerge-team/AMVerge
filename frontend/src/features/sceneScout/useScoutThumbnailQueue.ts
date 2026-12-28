import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAppStateStore } from "../../stores/appStore";
import { useUIStateStore } from "../../stores/UIStore";

const MAX_CONCURRENCY = 2;
const MAX_CACHE_SIZE = 300;
const THUMB_CACHE = new Map<string, string>();

type ThumbJob = {
  id: string;
  src: string;
  startSec: number;
  cacheKey: string;
};

export function scoutThumbCacheKey(src: string, startSec: number): string {
  return `${src}|${startSec}`;
}

export function clearScoutThumbCache(): void {
  THUMB_CACHE.clear();
}

function cacheSet(key: string, value: string): void {
  if (THUMB_CACHE.has(key)) THUMB_CACHE.delete(key);
  else if (THUMB_CACHE.size >= MAX_CACHE_SIZE) {
    const oldestKey = THUMB_CACHE.keys().next().value;
    if (oldestKey) THUMB_CACHE.delete(oldestKey);
  }
  THUMB_CACHE.set(key, value);
}

/** marks clips as having their thumbnail settled, with the frame when one was found */
function applyThumbnails(thumbs: Map<string, string | null>): void {
  if (thumbs.size === 0) return;
  if (useUIStateStore.getState().activePage !== "sceneScout") return;
  const state = useAppStateStore.getState();
  let changed = false;
  const next = state.clips.map((c) => {
    if (!thumbs.has(c.id)) return c;
    const thumbnail = thumbs.get(c.id);
    if (!c.scoutNeedsThumb && (!thumbnail || c.thumbnail === thumbnail)) return c;
    changed = true;
    return thumbnail ? { ...c, thumbnail, scoutNeedsThumb: false } : { ...c, scoutNeedsThumb: false };
  });
  if (changed) state.setClips(next);
}

/** shows a frame right away for hits without a stored thumbnail, while the database backfill writes the permanent one */
export function useScoutThumbnailQueue(): void {
  const clips = useAppStateStore((s) => s.clips);
  const importToken = useAppStateStore((s) => s.importToken);

  const activeWorkersRef = useRef(0);
  // survives re-runs: every finished thumbnail changes `clips`, and the others must not restart
  const inFlightRef = useRef(new Map<string, number>());
  const queueRef = useRef<ThumbJob[]>([]);
  const queuedIdsRef = useRef(new Set<string>());
  const pendingUpdatesRef = useRef(new Map<string, string | null>());
  const flushFrameRef = useRef<number | null>(null);
  const epochRef = useRef(0);

  const cancelScheduledFlush = () => {
    if (flushFrameRef.current === null) return;
    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(flushFrameRef.current);
    } else {
      window.clearTimeout(flushFrameRef.current);
    }
    flushFrameRef.current = null;
  };

  const flushUpdates = (expectedEpoch: number) => {
    flushFrameRef.current = null;
    if (expectedEpoch !== epochRef.current) {
      pendingUpdatesRef.current.clear();
      return;
    }
    if (pendingUpdatesRef.current.size === 0) return;
    const batch = new Map(pendingUpdatesRef.current);
    pendingUpdatesRef.current.clear();
    applyThumbnails(batch);
  };

  const scheduleUpdate = (id: string, dataUrl: string | null, expectedEpoch: number) => {
    if (expectedEpoch !== epochRef.current) return;
    pendingUpdatesRef.current.set(id, dataUrl);
    if (flushFrameRef.current !== null) return;
    if (typeof requestAnimationFrame === "function") {
      flushFrameRef.current = requestAnimationFrame(() => flushUpdates(expectedEpoch));
    } else {
      flushFrameRef.current = window.setTimeout(() => flushUpdates(expectedEpoch), 16);
    }
  };

  const pumpRef = useRef<() => void>(() => {});
  pumpRef.current = () => {
    const epoch = epochRef.current;
    while (activeWorkersRef.current < MAX_CONCURRENCY && queueRef.current.length > 0 && epoch === epochRef.current) {
      const job = queueRef.current.shift()!;
      queuedIdsRef.current.delete(job.id);
      if (inFlightRef.current.get(job.id) === epoch) continue;

      const cachedHit = THUMB_CACHE.get(job.cacheKey);
      if (cachedHit) {
        scheduleUpdate(job.id, cachedHit, epoch);
        continue;
      }

      activeWorkersRef.current += 1;
      inFlightRef.current.set(job.id, epoch);

      invoke<string | null>("extract_scout_thumbnail_memory", { videoPath: job.src, timestampSec: job.startSec })
        .catch(() => null)
        .then((dataUrl) => {
          if (dataUrl) cacheSet(job.cacheKey, dataUrl);
          if (epoch !== epochRef.current) return;
          scheduleUpdate(job.id, dataUrl, epoch);
        })
        .finally(() => {
          if (inFlightRef.current.get(job.id) === epoch) {
            inFlightRef.current.delete(job.id);
          }
          activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
          // always pump the current epoch so workers finishing from a prior search wake the next queue
          pumpRef.current();
        });
    }
  };

  // reset queue and bump epoch only when the result set changes or the page unmounts
  useEffect(() => {
    const epoch = ++epochRef.current;
    queueRef.current = [];
    queuedIdsRef.current.clear();
    inFlightRef.current.clear();
    pendingUpdatesRef.current.clear();
    cancelScheduledFlush();

    return () => {
      if (epochRef.current === epoch) {
        epochRef.current += 1;
      }
      queueRef.current = [];
      queuedIdsRef.current.clear();
      inFlightRef.current.clear();
      pendingUpdatesRef.current.clear();
      cancelScheduledFlush();
    };
  }, [importToken]);

  // incrementally enqueue newly visible clips without rebuilding the queue on every completed thumbnail
  useEffect(() => {
    const epoch = epochRef.current;
    const cached = new Map<string, string | null>();
    let enqueued = false;

    for (const clip of clips) {
      if (!clip.scoutNeedsThumb) continue;
      if (
        inFlightRef.current.get(clip.id) === epoch ||
        queuedIdsRef.current.has(clip.id) ||
        pendingUpdatesRef.current.has(clip.id)
      ) {
        continue;
      }
      const src = clip.originalPath || clip.src;
      const startSec = clip.startSec ?? 0;
      const cacheKey = scoutThumbCacheKey(src, startSec);
      const hit = THUMB_CACHE.get(cacheKey);
      if (hit) {
        cached.set(clip.id, hit);
      } else {
        queuedIdsRef.current.add(clip.id);
        queueRef.current.push({ id: clip.id, src, startSec, cacheKey });
        enqueued = true;
      }
    }

    if (cached.size > 0) applyThumbnails(cached);
    if (enqueued) pumpRef.current();
  }, [clips, importToken]);
}
