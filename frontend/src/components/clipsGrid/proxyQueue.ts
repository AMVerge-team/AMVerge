/** queues hevc proxy encodes for clips the webview can't decode, visible and hovered tiles first */
import { useRef, useCallback, useEffect } from "react";
import {
  PREVIEW_TRANSCODE_PRESETS,
  useGeneralSettingsStore,
} from "../../stores/settingsStore.ts";
import { invoke } from "@tauri-apps/api/core";
import { DeferredProxy, ProxyDemand } from "./types.ts";

const MAX_PROXY_CACHE_ENTRIES = 2000;
const DEFAULT_REQUESTER_ID = "__default__";

function currentProxyPreset() {
  const preset =
    PREVIEW_TRANSCODE_PRESETS[
      useGeneralSettingsStore.getState().previewTranscodeQuality
    ];
  return {
    height: preset.height,
    crf: preset.crf,
    cacheSuffix: `${preset.height}p${preset.crf}`,
  };
}

function makeProxyCacheKey(clipPath: string, cacheSuffix: string): string {
  return `${clipPath}::${cacheSuffix}`;
}

function isBetterDemand(a: ProxyDemand, b: ProxyDemand): boolean {
  const aPri = a.priority ? 1 : 0;
  const bPri = b.priority ? 1 : 0;
  if (aPri !== bPri) return aPri > bPri;
  if (a.order !== b.order) return a.order < b.order;
  return a.seq > b.seq;
}

export default function useViewportAwareProxyQueue() {
  const proxyCacheRef = useRef<Map<string, string>>(new Map());
  const proxyDeferredRef = useRef<Map<string, DeferredProxy>>(new Map());

  // one ffmpeg proxy job at a time; more can freeze low-end machines
  const proxyProcessingRef = useRef(false);
  const unmountedRef = useRef(false);

  // per-tile demand refcounting so scrolling 1 tile offscreen never cancels a shared episode proxy
  const proxyRequestersRef = useRef<Map<string, Map<string, ProxyDemand>>>(new Map());
  const proxyDemandRef = useRef<Map<string, ProxyDemand>>(new Map());
  const proxyDemandSeqRef = useRef(0);

  const proxyInFlightClipRef = useRef<string | null>(null);

  const recomputeAggregateDemand = useCallback((clipPath: string): boolean => {
    const requesters = proxyRequestersRef.current.get(clipPath);
    if (!requesters || requesters.size === 0) {
      proxyRequestersRef.current.delete(clipPath);
      proxyDemandRef.current.delete(clipPath);
      return false;
    }
    let best: ProxyDemand | null = null;
    for (const demand of requesters.values()) {
      if (!best || isBetterDemand(demand, best)) best = demand;
    }
    if (best) proxyDemandRef.current.set(clipPath, best);
    return true;
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      for (const [clipPath, deferred] of proxyDeferredRef.current) {
        if (proxyInFlightClipRef.current === clipPath) continue;
        deferred.reject(new Error("proxy queue unmounted"));
        proxyDeferredRef.current.delete(clipPath);
      }
      proxyRequestersRef.current.clear();
      proxyDemandRef.current.clear();
    };
  }, []);

  // pick the next clip that should get a proxy (prioritize hovered/visible)
  const pickNextProxyClip = useCallback((): string | null => {
    let best: { clipPath: string; demand: ProxyDemand } | null = null;

    for (const [clipPath, demand] of proxyDemandRef.current) {
      if (!proxyDeferredRef.current.has(clipPath)) continue;
      if (proxyInFlightClipRef.current === clipPath) continue;

      if (!best || isBetterDemand(demand, best.demand)) {
        best = { clipPath, demand };
      }
    }

    return best?.clipPath ?? null;
  }, []);

  const processProxyQueue = useCallback(async () => {
    if (proxyProcessingRef.current) return;
    proxyProcessingRef.current = true;

    try {
      while (!unmountedRef.current) {
        const clipPath = pickNextProxyClip();
        if (!clipPath) break;

        // quality read at dispatch time so a settings change applies to everything queued
        const preset = currentProxyPreset();
        const cacheKey = makeProxyCacheKey(clipPath, preset.cacheSuffix);
        const cached = proxyCacheRef.current.get(cacheKey);
        if (cached) {
          const deferred = proxyDeferredRef.current.get(clipPath);
          if (deferred) {
            deferred.resolve(cached);
            proxyDeferredRef.current.delete(clipPath);
          }
          continue;
        }

        const deferred = proxyDeferredRef.current.get(clipPath);
        if (!deferred) continue;

        try {
          proxyInFlightClipRef.current = clipPath;
          const proxyPath = await invoke<string>("ensure_preview_proxy", {
            clipPath,
            previewHeight: preset.height,
            previewCrf: preset.crf,
          });
          if (!proxyPath) throw new Error("ensure_preview_proxy returned empty path");

          if (proxyCacheRef.current.has(cacheKey)) {
            proxyCacheRef.current.delete(cacheKey);
          } else if (proxyCacheRef.current.size >= MAX_PROXY_CACHE_ENTRIES) {
            const oldest = proxyCacheRef.current.keys().next().value;
            if (oldest !== undefined) proxyCacheRef.current.delete(oldest);
          }
          proxyCacheRef.current.set(cacheKey, proxyPath);
          deferred.resolve(proxyPath);
        } catch (err) {
          deferred.reject(err);
        } finally {
          if (proxyInFlightClipRef.current === clipPath) proxyInFlightClipRef.current = null;
          proxyDeferredRef.current.delete(clipPath);
        }
      }
    } finally {
      proxyProcessingRef.current = false;
    }
  }, [pickNextProxyClip]);

  // request a proxy for a clip, optionally with priority (e.g., hovered)
  const requestProxySequential = useCallback(
    (clipPath: string, priority: boolean) => {
      const preset = currentProxyPreset();
      const cached = proxyCacheRef.current.get(makeProxyCacheKey(clipPath, preset.cacheSuffix));
      if (cached) return Promise.resolve(cached);

      const existing = proxyDeferredRef.current.get(clipPath);
      if (existing) return existing.promise;

      let resolve!: (proxyPath: string) => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
      });

      proxyDeferredRef.current.set(clipPath, { promise, resolve, reject });

      const seq = ++proxyDemandSeqRef.current;
      const existingDemand = proxyDemandRef.current.get(clipPath);
      proxyDemandRef.current.set(clipPath, {
        order: existingDemand?.order ?? Number.POSITIVE_INFINITY,
        priority: priority || existingDemand?.priority === true,
        seq,
      });

      void processProxyQueue();
      return promise;
    },
    [processProxyQueue]
  );

  // report demand for a proxy (called by tiles as they become visible/hovered)
  const reportProxyDemand = useCallback(
    (
      clipPath: string,
      demand: { order: number; priority: boolean } | null,
      requesterId: string = DEFAULT_REQUESTER_ID
    ) => {
      if (!demand) {
        const requesters = proxyRequestersRef.current.get(clipPath);
        if (requesters) {
          requesters.delete(requesterId);
        }
        const stillDemanded = recomputeAggregateDemand(clipPath);
        if (stillDemanded) return;

        // if this was enqueued and no visible tiles still want it before processing, cancel it
        const preset = currentProxyPreset();
        const deferred = proxyDeferredRef.current.get(clipPath);
        if (
          deferred &&
          proxyInFlightClipRef.current !== clipPath &&
          !proxyCacheRef.current.has(makeProxyCacheKey(clipPath, preset.cacheSuffix))
        ) {
          deferred.reject(new Error("proxy request cancelled (no longer visible)"));
          proxyDeferredRef.current.delete(clipPath);
        }
        return;
      }

      const seq = ++proxyDemandSeqRef.current;
      let requesters = proxyRequestersRef.current.get(clipPath);
      if (!requesters) {
        requesters = new Map();
        proxyRequestersRef.current.set(clipPath, requesters);
      }
      requesters.set(requesterId, {
        order: demand.order,
        priority: demand.priority,
        seq,
      });
      recomputeAggregateDemand(clipPath);

      void processProxyQueue();
    },
    [processProxyQueue, recomputeAggregateDemand]
  );

  return { requestProxySequential, reportProxyDemand };
}
