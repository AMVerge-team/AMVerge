import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EpisodeEntry } from "../types/domain";

const STORE_KEY = "amverge_episode_panel_v1";

function makeEpisode(id: string): EpisodeEntry {
  return {
    id,
    displayName: `${id}.mkv`,
    videoPath: `/fake/${id}.mkv`,
    folderId: null,
    importedAt: 1700000000000,
    importMethod: "video_files",
    clips: [],
  };
}

type FakeIdbOptions = {
  initial?: Record<string, string>;
  throwOnOpenAttempts?: Set<number>;
  abortTxAttempts?: Set<number>;
  abortReadonly?: boolean;
  failReadwrite?: boolean;
  delayReadwrite?: boolean;
  delayDelete?: boolean;
};

function createFakeIndexedDB(options: FakeIdbOptions = {}) {
  const data = new Map<string, string>(Object.entries(options.initial ?? {}));
  const writes: string[] = [];
  let openAttempts = 0;
  let txAttempts = 0;
  let closed = false;
  let abortReadonly = options.abortReadonly ?? false;
  let failReadwrite = options.failReadwrite ?? false;
  let delayReadwrite = options.delayReadwrite ?? false;
  let lastDb: Record<string, unknown> | null = null;
  let releasePendingDelete: (() => void) | null = null;
  let markDeleteStarted: (() => void) | null = null;
  const deleteStarted = new Promise<void>((resolve) => {
    markDeleteStarted = resolve;
  });
  let releasePendingWrite: (() => void) | null = null;
  let markWriteStarted: (() => void) | null = null;
  let writeStarted = new Promise<void>((resolve) => {
    markWriteStarted = resolve;
  });

  const makeStore = (
    tx: {
      error: Error | null;
      oncomplete: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
    },
    shouldAbort: boolean,
    shouldFailWrite: boolean,
    shouldDelayWrite: boolean
  ) => {
    const reqs: Array<() => void> = [];
    let hasDelayedDelete = false;
    const finishTx = () => {
      if (shouldAbort) {
        tx.error = new Error("Simulated IndexedDB transaction abort");
        tx.onabort?.();
        return;
      }
      if (shouldFailWrite) {
        tx.error = new Error("Simulated IndexedDB write error");
        tx.onerror?.();
        return;
      }
      for (const run of reqs) run();
      tx.oncomplete?.();
    };
    const scheduleTx = () => {
      if (reqs.length === 1) {
        queueMicrotask(() => {
          if (hasDelayedDelete) {
            markDeleteStarted?.();
            releasePendingDelete = () => {
              releasePendingDelete = null;
              finishTx();
            };
            return;
          }
          if (shouldDelayWrite) {
            markWriteStarted?.();
            releasePendingWrite = () => {
              releasePendingWrite = null;
              finishTx();
            };
            return;
          }
          finishTx();
        });
      }
    };

    return {
      get(key: string) {
        const req: {
          result?: unknown;
          error?: Error | null;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
        } = {
          onsuccess: null,
          onerror: null,
        };
        reqs.push(() => {
          req.result = data.has(key) ? data.get(key) : undefined;
          req.onsuccess?.();
        });
        scheduleTx();
        return req;
      },
      put(value: string, key: string) {
        reqs.push(() => {
          writes.push(`put:${key}`);
          data.set(key, value);
        });
        scheduleTx();
      },
      delete(keyOrRange: string | { lower?: string; upper?: string }) {
        if (options.delayDelete && typeof keyOrRange !== "string") {
          hasDelayedDelete = true;
        }
        reqs.push(() => {
          if (typeof keyOrRange === "string") {
            writes.push(`del:${keyOrRange}`);
            data.delete(keyOrRange);
          } else if (
            keyOrRange &&
            typeof keyOrRange.lower === "string" &&
            typeof keyOrRange.upper === "string"
          ) {
            writes.push(`delRange:${keyOrRange.lower}`);
            for (const k of [...data.keys()]) {
              if (k >= keyOrRange.lower && k <= keyOrRange.upper) {
                data.delete(k);
              }
            }
          }
        });
        scheduleTx();
      },
    };
  };

  const fakeIdb = {
    open(_name: string, _version?: number) {
      openAttempts += 1;
      if (options.throwOnOpenAttempts?.has(openAttempts)) {
        throw new Error(`Simulated synchronous indexedDB.open failure #${openAttempts}`);
      }
      closed = false;
      const db: Record<string, unknown> = {
        onclose: null as (() => void) | null,
        onversionchange: null as (() => void) | null,
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        close() {
          closed = true;
        },
        transaction(_storeName: string, mode?: string) {
          if (closed) {
            throw new Error("InvalidStateError: database connection is closing");
          }
          txAttempts += 1;
          const shouldAbort =
            (options.abortTxAttempts?.has(txAttempts) ?? false) ||
            (abortReadonly && mode === "readonly");
          const shouldFailWrite = failReadwrite && mode === "readwrite";
          const shouldDelayWrite = delayReadwrite && mode === "readwrite";
          const tx = {
            error: null as Error | null,
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore: () => store,
          };
          const store = makeStore(tx, shouldAbort, shouldFailWrite, shouldDelayWrite);
          return tx;
        },
      };
      lastDb = db;
      const req = {
        result: db,
        error: null as Error | null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };
      queueMicrotask(() => {
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    fakeIdb,
    data,
    writes,
    getOpenAttempts: () => openAttempts,
    getTxAttempts: () => txAttempts,
    setAbortReadonly: (value: boolean) => {
      abortReadonly = value;
    },
    setFailReadwrite: (value: boolean) => {
      failReadwrite = value;
    },
    setDelayReadwrite: (value: boolean) => {
      delayReadwrite = value;
      if (value) {
        writeStarted = new Promise<void>((resolve) => {
          markWriteStarted = resolve;
        });
      }
    },
    getWriteStarted: () => writeStarted,
    releaseWrite: () => releasePendingWrite?.(),
    simulateClose: () => {
      closed = true;
      (lastDb?.onclose as (() => void) | null)?.();
    },
    simulateSilentClose: () => {
      closed = true;
    },
    simulateVersionChange: () => {
      (lastDb?.onversionchange as (() => void) | null)?.();
    },
    deleteStarted,
    releaseDelete: () => releasePendingDelete?.(),
  };
}

function seedSplit(ids: string[], overrides: Record<string, string> = {}): Record<string, string> {
  const initial: Record<string, string> = {
    [STORE_KEY]: JSON.stringify({ layout: 2, ids, version: 0 }),
  };
  for (const id of ids) {
    initial[`${STORE_KEY}:ep:${id}`] = JSON.stringify(makeEpisode(id));
  }
  return { ...initial, ...overrides };
}

async function waitForMicrotasks(ticks = 40): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe("episodePersistStorage failure recovery", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("IDBKeyRange", {
      bound: (lower: string, upper: string) => ({ lower, upper }),
    });
  });

  afterEach(() => {
    warnSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("hydrates healthy split entries in order without writing back on incidental updates", async () => {
    const fake = createFakeIndexedDB({ initial: seedSplit(["ep1", "ep2", "ep3"]) });
    vi.stubGlobal("indexedDB", fake.fakeIdb);

    const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
    await waitForEpisodes();

    expect(useEpisodePanelRuntimeStore.persist.hasHydrated()).toBe(true);
    expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual([
      "ep1",
      "ep2",
      "ep3",
    ]);

    useEpisodePanelRuntimeStore.getState().setSelectedEpisodeId("ep2");
    useEpisodePanelRuntimeStore.getState().setOpenedEpisodeId("ep2");
    await waitForMicrotasks();
    expect(fake.writes).toEqual([]);
  });

  for (const [label, badRaw] of [
    ["null", "null"],
    ["array", "[]"],
    ["mismatched id", JSON.stringify({ id: "other" })],
    ["truncated json", "{"],
  ] as const) {
    it(`skips damaged split entry (${label}), keeps healthy order, and performs no hydration writes`, async () => {
      const fake = createFakeIndexedDB({
        initial: seedSplit(["a", "b", "c"], { [`${STORE_KEY}:ep:b`]: badRaw }),
      });
      vi.stubGlobal("indexedDB", fake.fakeIdb);

      const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
      await waitForEpisodes();

      expect(useEpisodePanelRuntimeStore.persist.hasHydrated()).toBe(true);
      expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual(["a", "c"]);
      expect(fake.writes).toEqual([]);
    });
  }

  it("recovers from split readEpisodes abort without overwriting saved data on incidental updates and allows retry", async () => {
    const fake = createFakeIndexedDB({
      initial: seedSplit(["a", "b", "c"]),
      // tx #1 reads split index; tx #2 reads episode records and aborts
      abortTxAttempts: new Set([2]),
    });
    vi.stubGlobal("indexedDB", fake.fakeIdb);

    const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
    await waitForEpisodes();

    expect(useEpisodePanelRuntimeStore.persist.hasHydrated()).toBe(true);
    expect(useEpisodePanelRuntimeStore.getState().episodes).toEqual([]);
    expect(fake.writes).toEqual([]);

    // incidental store updates must not persist an empty library over unread saved episodes
    const state = useEpisodePanelRuntimeStore.getState();
    state.setSelectedEpisodeId("a");
    state.setSelectedFolderId("f1");
    state.setOpenedEpisodeId("a");
    state.setIsHydratingEpisodes(true);
    state.resetEpisodePanelRuntime();
    await waitForMicrotasks();

    expect(fake.writes).toEqual([]);
    expect(fake.data.get(STORE_KEY)).toBe(JSON.stringify({ layout: 2, ids: ["a", "b", "c"], version: 0 }));

    // retrying rehydrate once indexeddb is healthy restores the saved library intact
    await useEpisodePanelRuntimeStore.persist.rehydrate();
    expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual(["a", "b", "c"]);
    expect(fake.writes).toEqual([]);
  });

  it("recovers from initial index readFromDb abort without overwriting saved data and allows retry", async () => {
    const fake = createFakeIndexedDB({
      initial: seedSplit(["a", "b"]),
      // tx #1 reads split index and aborts
      abortTxAttempts: new Set([1]),
    });
    vi.stubGlobal("indexedDB", fake.fakeIdb);

    const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
    await waitForEpisodes();

    expect(useEpisodePanelRuntimeStore.persist.hasHydrated()).toBe(true);
    expect(useEpisodePanelRuntimeStore.getState().episodes).toEqual([]);

    useEpisodePanelRuntimeStore.getState().setIsHydratingEpisodes(false);
    useEpisodePanelRuntimeStore.getState().setSelectedFolderId(null);
    await waitForMicrotasks();
    expect(fake.writes).toEqual([]);

    await useEpisodePanelRuntimeStore.persist.rehydrate();
    expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual(["a", "b"]);
  });

  it("recovers openDb after synchronous open throw, onclose, onversionchange, and silent close", async () => {
    const key = "amverge_recovery_test_v1";
    // fail both writeSplit (#1) and fallback writeToDb (#2) so the first write falls back to localStorage
    const fake = createFakeIndexedDB({ throwOnOpenAttempts: new Set([1, 2]) });
    vi.stubGlobal("indexedDB", fake.fakeIdb);

    const { coalescedPersistStorage } = await import("../utils/episodePersistStorage");
    const storage = coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();

    // attempts #1 and #2 throw synchronously without poisoning dbPromise
    storage.setItem(key, { state: { episodes: [makeEpisode("ep1")] }, version: 0 });
    await waitForMicrotasks();
    expect(fake.getOpenAttempts()).toBe(2);
    expect(localStorage.getItem(key)).toContain("ep1");

    // attempt #3 reopens indexeddb and writes split layout, clearing localstorage
    await storage.removeItem(key);
    storage.setItem(key, { state: { episodes: [makeEpisode("ep2")] }, version: 0 });
    await waitForMicrotasks();
    expect(fake.getOpenAttempts()).toBe(3);
    expect(fake.data.get(key)).toBe(JSON.stringify({ layout: 2, ids: ["ep2"], version: 0 }));
    expect(localStorage.getItem(key)).toBeNull();

    // onclose clears cached handle and reopens cleanly
    fake.simulateClose();
    await storage.removeItem(key);
    storage.setItem(key, { state: { episodes: [makeEpisode("ep3")] }, version: 0 });
    await waitForMicrotasks();
    expect(fake.getOpenAttempts()).toBe(4);
    expect(fake.data.get(`${key}:ep:ep3`)).toContain("ep3");

    // onversionchange closes and clears cached handle
    fake.simulateVersionChange();
    await storage.removeItem(key);
    storage.setItem(key, { state: { episodes: [makeEpisode("ep4")] }, version: 0 });
    await waitForMicrotasks();
    expect(fake.getOpenAttempts()).toBe(5);
    expect(fake.data.get(`${key}:ep:ep4`)).toContain("ep4");

    // silent close before onclose retries once and still writes split layout
    fake.simulateSilentClose();
    await storage.removeItem(key);
    storage.setItem(key, { state: { episodes: [makeEpisode("ep5")] }, version: 0 });
    await waitForMicrotasks();
    expect(fake.getOpenAttempts()).toBe(6);
    expect(fake.data.get(key)).toBe(JSON.stringify({ layout: 2, ids: ["ep5"], version: 0 }));
  });

  it("serializes writes arriving during IndexedDB removeSplit so new episodes land after delete", async () => {
    const key = "amverge_remove_race_v1";
    const fake = createFakeIndexedDB({
      initial: {
        [key]: JSON.stringify({ layout: 2, ids: ["old_ep"], version: 0 }),
        [`${key}:ep:old_ep`]: JSON.stringify(makeEpisode("old_ep")),
      },
      delayDelete: true,
    });
    vi.stubGlobal("indexedDB", fake.fakeIdb);

    const { coalescedPersistStorage } = await import("../utils/episodePersistStorage");
    const storage = coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();

    const removePromise = storage.removeItem(key);
    await fake.deleteStarted;

    // concurrent write during active split delete must queue until remove completes
    storage.setItem(key, { state: { episodes: [makeEpisode("new_ep")] }, version: 0 });
    await waitForMicrotasks();
    expect(fake.data.has(`${key}:ep:new_ep`)).toBe(false);

    fake.releaseDelete();
    await removePromise;
    await waitForMicrotasks();

    expect(fake.data.has(`${key}:ep:old_ep`)).toBe(false);
    expect(fake.data.get(key)).toBe(JSON.stringify({ layout: 2, ids: ["new_ep"], version: 0 }));
    expect(fake.data.get(`${key}:ep:new_ep`)).toContain("new_ep");
  });

  it("migrates valid legacy v1 localStorage payloads to split IndexedDB and ignores malformed root payloads", async () => {
    const fake = createFakeIndexedDB();
    vi.stubGlobal("indexedDB", fake.fakeIdb);

    // legacy v1 shape without state wrapper
    localStorage.setItem(STORE_KEY, JSON.stringify({ episodes: [makeEpisode("v1_a"), makeEpisode("v1_b")] }));

    const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
    await waitForEpisodes();

    expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual(["v1_a", "v1_b"]);

    // next write upgrades persisted data to split layout and removes legacy localstorage entry
    useEpisodePanelRuntimeStore
      .getState()
      .setEpisodes((prev) => [...prev, makeEpisode("v2_c")]);
    await waitForMicrotasks();

    expect(fake.data.get(STORE_KEY)).toBe(
      JSON.stringify({ layout: 2, ids: ["v1_a", "v1_b", "v2_c"], version: 0 })
    );
    expect(fake.data.get(`${STORE_KEY}:ep:v1_a`)).toContain("v1_a");
    expect(fake.data.get(`${STORE_KEY}:ep:v2_c`)).toContain("v2_c");
    expect(localStorage.getItem(STORE_KEY)).toBeNull();

    // malformed root payloads reset safely to null without throwing
    const { coalescedPersistStorage } = await import("../utils/episodePersistStorage");
    const storage = coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
    for (const badRoot of ["null", "[]", '{"state":{"episodes":"bad"}}']) {
      fake.data.set("amverge_bad_root", badRoot);
      await expect(storage.getItem("amverge_bad_root")).resolves.toBeNull();
    }
  });

  for (const [label, localRaw] of [
    ["stale copy", JSON.stringify({ state: { episodes: [makeEpisode("stale")] }, version: 0 })],
    ["damaged copy", "{"],
  ] as const) {
    it(`never migrates ${label} from localStorage into IndexedDB after a read abort`, async () => {
      const fake = createFakeIndexedDB({
        initial: seedSplit(["good_a", "good_b"]),
        abortTxAttempts: new Set([1]),
      });
      vi.stubGlobal("indexedDB", fake.fakeIdb);
      localStorage.setItem(STORE_KEY, localRaw);

      const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
      await waitForEpisodes();

      expect(fake.writes).toEqual([]);
      useEpisodePanelRuntimeStore.getState().setSelectedFolderId("folder_1");
      await waitForMicrotasks();

      expect(fake.writes).toEqual([]);
      expect(JSON.parse(fake.data.get(STORE_KEY)!).ids).toEqual(["good_a", "good_b"]);

      await useEpisodePanelRuntimeStore.persist.rehydrate();
      expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual([
        "good_a",
        "good_b",
      ]);
    });
  }

  for (const [label, abortAt] of [
    ["index read abort", 1],
    ["record read abort", 2],
  ] as const) {
    it(`recovers unseen prior episodes before persisting successive imports after ${label}`, async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const fake = createFakeIndexedDB({
          initial: seedSplit(["prior_a", "prior_b"]),
          abortTxAttempts: new Set([abortAt]),
        });
        vi.stubGlobal("indexedDB", fake.fakeIdb);

        const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
        await waitForEpisodes();
        expect(fake.writes).toEqual([]);

        useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("imp_1")]);
        await waitForMicrotasks();
        await vi.advanceTimersByTimeAsync(400);

        useEpisodePanelRuntimeStore.getState().setSelectedEpisodeId("imp_1");
        useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("imp_2")]);
        await waitForMicrotasks();
        await vi.advanceTimersByTimeAsync(400);

        expect(JSON.parse(fake.data.get(STORE_KEY)!).ids).toEqual([
          "prior_a",
          "prior_b",
          "imp_1",
          "imp_2",
        ]);

        await useEpisodePanelRuntimeStore.persist.rehydrate();
        expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual([
          "prior_a",
          "prior_b",
          "imp_1",
          "imp_2",
        ]);
      } finally {
        vi.useRealTimers();
      }
    });
  }

  it("refuses partial overwrites while reads stay unavailable, avoids retry loops, and recovers once readable", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fake = createFakeIndexedDB({
        initial: seedSplit(["prior_a"]),
        abortReadonly: true,
      });
      vi.stubGlobal("indexedDB", fake.fakeIdb);

      const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
      await waitForEpisodes();

      useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("new_1")]);
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(500);

      // repeated incidental updates while down must not loop or overwrite existing data
      useEpisodePanelRuntimeStore.getState().setSelectedEpisodeId("new_1");
      useEpisodePanelRuntimeStore.getState().setSelectedFolderId("f1");
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(1000);

      expect(fake.writes).toEqual([]);
      expect(JSON.parse(fake.data.get(STORE_KEY)!).ids).toEqual(["prior_a"]);
      expect(fake.getTxAttempts()).toBeLessThan(5);

      // once storage becomes readable again, a subsequent import recovers prior_a and persists both
      fake.setAbortReadonly(false);
      useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("new_2")]);
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(500);

      expect(JSON.parse(fake.data.get(STORE_KEY)!).ids).toEqual(["prior_a", "new_1", "new_2"]);
      await useEpisodePanelRuntimeStore.persist.rehydrate();
      expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual([
        "prior_a",
        "new_1",
        "new_2",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the hydrated library intact when a later restore rehydrate() fails", async () => {
    const fake = createFakeIndexedDB({
      initial: seedSplit(["keep_a"]),
      // tx #1 + #2 hydrate keep_a; tx #3 fails during rehydrate()
      abortTxAttempts: new Set([3]),
    });
    vi.stubGlobal("indexedDB", fake.fakeIdb);
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({ state: { episodes: [makeEpisode("stale")] }, version: 0 })
    );

    const { useEpisodePanelRuntimeStore, waitForEpisodes } = await import("../stores/episodeStore");
    await waitForEpisodes();
    expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual(["keep_a"]);

    await useEpisodePanelRuntimeStore.persist.rehydrate();
    useEpisodePanelRuntimeStore.getState().setSelectedFolderId("f1");
    await waitForMicrotasks();

    expect(fake.writes).toEqual([]);
    expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual(["keep_a"]);
    expect(JSON.parse(fake.data.get(STORE_KEY)!).ids).toEqual(["keep_a"]);

    await useEpisodePanelRuntimeStore.persist.rehydrate();
    expect(useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual(["keep_a"]);
  });

  it("preserves recovered DB record for unchanged colliding fallback across repeated imports while honoring later edits and removals", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const dbGood: EpisodeEntry = { ...makeEpisode("good"), displayName: "fresh_db" };
      const staleGood: EpisodeEntry = { ...makeEpisode("good"), displayName: "stale_local" };

      // (a) unrelated imports keep fresh db record and unseen prior order
      const fakeImport = createFakeIndexedDB({
        initial: {
          ...seedSplit(["unseen_a", "good"]),
          [`${STORE_KEY}:ep:good`]: JSON.stringify(dbGood),
        },
        abortTxAttempts: new Set([1]),
      });
      vi.stubGlobal("indexedDB", fakeImport.fakeIdb);
      localStorage.setItem(STORE_KEY, JSON.stringify({ state: { episodes: [staleGood] }, version: 0 }));

      const modImport = await import("../stores/episodeStore");
      await modImport.waitForEpisodes();
      modImport.useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("other")]);
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      modImport.useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("last")]);
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);

      expect(JSON.parse(fakeImport.data.get(STORE_KEY)!).ids).toEqual(["unseen_a", "good", "other", "last"]);
      expect(JSON.parse(fakeImport.data.get(`${STORE_KEY}:ep:good`)!).displayName).toBe("fresh_db");
      await modImport.useEpisodePanelRuntimeStore.persist.rehydrate();
      expect(modImport.useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual([
        "unseen_a",
        "good",
        "other",
        "last",
      ]);
      expect(modImport.useEpisodePanelRuntimeStore.getState().episodes[1].displayName).toBe("fresh_db");

      // (b) deleting a visible colliding fallback item never resurrects it on subsequent imports while keeping unseen prior
      vi.resetModules();
      localStorage.clear();
      const fakeDelete = createFakeIndexedDB({
        initial: {
          ...seedSplit(["unseen_a", "good"]),
          [`${STORE_KEY}:ep:good`]: JSON.stringify(dbGood),
        },
        abortTxAttempts: new Set([1]),
      });
      vi.stubGlobal("indexedDB", fakeDelete.fakeIdb);
      localStorage.setItem(STORE_KEY, JSON.stringify({ state: { episodes: [staleGood] }, version: 0 }));

      const modDelete = await import("../stores/episodeStore");
      await modDelete.waitForEpisodes();
      modDelete.useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("other")]);
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      modDelete.useEpisodePanelRuntimeStore
        .getState()
        .setEpisodes((prev) => prev.filter((ep) => ep.id !== "good"));
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      modDelete.useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("last")]);
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);

      expect(JSON.parse(fakeDelete.data.get(STORE_KEY)!).ids).toEqual(["unseen_a", "other", "last"]);
      expect(fakeDelete.data.has(`${STORE_KEY}:ep:good`)).toBe(false);
      await modDelete.useEpisodePanelRuntimeStore.persist.rehydrate();
      expect(modDelete.useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual([
        "unseen_a",
        "other",
        "last",
      ]);

      // (c) explicit user edit on a colliding fallback item persists across later unrelated imports
      vi.resetModules();
      localStorage.clear();
      const fakeEdit = createFakeIndexedDB({
        initial: {
          ...seedSplit(["good"]),
          [`${STORE_KEY}:ep:good`]: JSON.stringify(dbGood),
        },
        abortTxAttempts: new Set([1]),
      });
      vi.stubGlobal("indexedDB", fakeEdit.fakeIdb);
      localStorage.setItem(STORE_KEY, JSON.stringify({ state: { episodes: [staleGood] }, version: 0 }));

      const modEdit = await import("../stores/episodeStore");
      await modEdit.waitForEpisodes();
      modEdit.useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("other")]);
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      modEdit.useEpisodePanelRuntimeStore
        .getState()
        .setEpisodes((prev) => prev.map((ep) => (ep.id === "good" ? { ...ep, displayName: "edited_by_user" } : ep)));
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      modEdit.useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("last")]);
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);

      expect(JSON.parse(fakeEdit.data.get(`${STORE_KEY}:ep:good`)!).displayName).toBe("edited_by_user");
      await modEdit.useEpisodePanelRuntimeStore.persist.rehydrate();
      expect(modEdit.useEpisodePanelRuntimeStore.getState().episodes.map((ep) => ep.id)).toEqual([
        "good",
        "other",
        "last",
      ]);
      expect(modEdit.useEpisodePanelRuntimeStore.getState().episodes[0].displayName).toBe("edited_by_user");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("episodePersistStorage write-side ordering and failed-write durability", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("IDBKeyRange", {
      bound: (lower: string, upper: string) => ({ lower, upper }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    warnSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("recovers acknowledged localStorage fallback for rename, import, and delete across restarts and reconciles to IndexedDB", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    for (const mode of ["rename", "import", "delete"] as const) {
      vi.resetModules();
      localStorage.clear();
      const fake = createFakeIndexedDB({ initial: seedSplit(["ep1"]) });
      vi.stubGlobal("indexedDB", fake.fakeIdb);

      const mod1 = await import("../stores/episodeStore");
      await mod1.waitForEpisodes();
      expect(mod1.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.id)).toEqual(["ep1"]);

      fake.setFailReadwrite(true);
      if (mode === "rename") {
        mod1.useEpisodePanelRuntimeStore
          .getState()
          .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "renamed.mkv" })));
      } else if (mode === "import") {
        mod1.useEpisodePanelRuntimeStore.getState().setEpisodes((prev) => [...prev, makeEpisode("ep2")]);
      } else {
        mod1.useEpisodePanelRuntimeStore.getState().setEpisodes([]);
      }
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);

      // single atomic valid legacy json stays compatible with existing localstorage readers
      const rawFallback = localStorage.getItem(STORE_KEY);
      expect(rawFallback).not.toBeNull();
      const parsedFallback = JSON.parse(rawFallback!);
      const expectedNames =
        mode === "rename" ? ["renamed.mkv"] : mode === "import" ? ["ep1.mkv", "ep2.mkv"] : [];
      expect(parsedFallback.state.episodes.map((e: EpisodeEntry) => e.displayName)).toEqual(expectedNames);

      // restart #1 while indexeddb is still unwritable keeps fallback intact
      vi.resetModules();
      const modWhileDown = await import("../stores/episodeStore");
      await modWhileDown.waitForEpisodes();
      expect(
        modWhileDown.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.displayName)
      ).toEqual(expectedNames);
      expect(localStorage.getItem(STORE_KEY)).not.toBeNull();

      // restart #2 once indexeddb recovers reconciles to indexeddb and clears localstorage
      fake.setFailReadwrite(false);
      vi.resetModules();
      const mod2 = await import("../stores/episodeStore");
      await mod2.waitForEpisodes();
      expect(mod2.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.displayName)).toEqual(
        expectedNames
      );
      expect(localStorage.getItem(STORE_KEY)).toBeNull();

      // restart #3 reads reconciled data directly from indexeddb
      vi.resetModules();
      const mod3 = await import("../stores/episodeStore");
      await mod3.waitForEpisodes();
      expect(mod3.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.displayName)).toEqual(
        expectedNames
      );
    }
  });

  it("retains prior acknowledged fallback when a later fallback write fails quota", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fake = createFakeIndexedDB({ initial: seedSplit(["ep1"]), failReadwrite: true });
    vi.stubGlobal("indexedDB", fake.fakeIdb);

    const mod1 = await import("../stores/episodeStore");
    await mod1.waitForEpisodes();

    mod1.useEpisodePanelRuntimeStore
      .getState()
      .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "saved_v1.mkv" })));
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);

    // second write hits quota on localstorage and must leave the previous fallback untouched
    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    mod1.useEpisodePanelRuntimeStore
      .getState()
      .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "lost_v2.mkv" })));
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);
    setSpy.mockRestore();

    fake.setFailReadwrite(false);
    vi.resetModules();
    const mod2 = await import("../stores/episodeStore");
    await mod2.waitForEpisodes();
    expect(mod2.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.displayName)).toEqual([
      "saved_v1.mkv",
    ]);

    vi.resetModules();
    const mod3 = await import("../stores/episodeStore");
    await mod3.waitForEpisodes();
    expect(mod3.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.displayName)).toEqual([
      "saved_v1.mkv",
    ]);
  });

  it("ignores malformed marked fallback and blocked localStorage reads without overriding valid IndexedDB data", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    // (a) malformed marked fallback must never become authoritative empty over healthy db
    const fakeMalformed = createFakeIndexedDB({
      initial: seedSplit(["ep1"]),
      failReadwrite: true,
    });
    vi.stubGlobal("indexedDB", fakeMalformed.fakeIdb);

    const mod1 = await import("../stores/episodeStore");
    await mod1.waitForEpisodes();
    mod1.useEpisodePanelRuntimeStore
      .getState()
      .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "renamed.mkv" })));
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);

    const corrupted = JSON.parse(localStorage.getItem(STORE_KEY)!);
    corrupted.state.episodes = [null, { id: "" }];
    localStorage.setItem(STORE_KEY, JSON.stringify(corrupted));

    fakeMalformed.setFailReadwrite(false);
    vi.resetModules();
    const mod2 = await import("../stores/episodeStore");
    await mod2.waitForEpisodes();
    expect(mod2.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.id)).toEqual(["ep1"]);
    expect(mod2.useEpisodePanelRuntimeStore.getState().episodes[0].displayName).toBe("ep1.mkv");

    // (b) blocked localstorage read falls back cleanly to healthy indexeddb
    vi.resetModules();
    localStorage.clear();
    const fakeBlocked = createFakeIndexedDB({
      initial: seedSplit(["ep1"]),
      failReadwrite: true,
    });
    vi.stubGlobal("indexedDB", fakeBlocked.fakeIdb);

    const modB1 = await import("../stores/episodeStore");
    await modB1.waitForEpisodes();
    modB1.useEpisodePanelRuntimeStore
      .getState()
      .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "renamed.mkv" })));
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);

    const getSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    fakeBlocked.setFailReadwrite(false);
    vi.resetModules();
    const modB2 = await import("../stores/episodeStore");
    await modB2.waitForEpisodes();
    getSpy.mockRestore();

    expect(modB2.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.displayName)).toEqual([
      "ep1.mkv",
    ]);
  });

  it("supersedes fallback on later IndexedDB save or removeItem, keeps healthy DB over unmarked legacy, and handles delete-then-append across read outage", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    // (a) later good indexeddb write supersedes fallback
    const fakeLater = createFakeIndexedDB({
      initial: seedSplit(["ep1"]),
      failReadwrite: true,
    });
    vi.stubGlobal("indexedDB", fakeLater.fakeIdb);
    const modL1 = await import("../stores/episodeStore");
    await modL1.waitForEpisodes();
    modL1.useEpisodePanelRuntimeStore
      .getState()
      .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "fallback.mkv" })));
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);
    expect(localStorage.getItem(STORE_KEY)).toContain("fallback.mkv");

    fakeLater.setFailReadwrite(false);
    modL1.useEpisodePanelRuntimeStore
      .getState()
      .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "latest_db.mkv" })));
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);
    expect(localStorage.getItem(STORE_KEY)).toBeNull();

    vi.resetModules();
    const modL2 = await import("../stores/episodeStore");
    await modL2.waitForEpisodes();
    expect(modL2.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.displayName)).toEqual([
      "latest_db.mkv",
    ]);

    // (b) removeItem supersedes fallback
    vi.resetModules();
    localStorage.clear();
    const fakeRemove = createFakeIndexedDB({
      initial: seedSplit(["ep1"]),
      failReadwrite: true,
    });
    vi.stubGlobal("indexedDB", fakeRemove.fakeIdb);
    const { coalescedPersistStorage } = await import("../utils/episodePersistStorage");
    const storageR = coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
    await storageR.getItem(STORE_KEY);
    storageR.setItem(STORE_KEY, { state: { episodes: [makeEpisode("ep2")] }, version: 0 });
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);
    expect(localStorage.getItem(STORE_KEY)).toContain("ep2");

    fakeRemove.setFailReadwrite(false);
    await storageR.removeItem(STORE_KEY);
    expect(localStorage.getItem(STORE_KEY)).toBeNull();
    expect(await storageR.getItem(STORE_KEY)).toBeNull();

    // (c) unmarked legacy localstorage still loses to healthy indexeddb
    vi.resetModules();
    localStorage.clear();
    const fakeUnmarked = createFakeIndexedDB({ initial: seedSplit(["ep1"]) });
    vi.stubGlobal("indexedDB", fakeUnmarked.fakeIdb);
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({ state: { episodes: [makeEpisode("stale_legacy")] }, version: 0 })
    );
    const modU = await import("../stores/episodeStore");
    await modU.waitForEpisodes();
    expect(modU.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.id)).toEqual(["ep1"]);

    // (d) delete during write outage, restart during read outage, then recover and append never resurrects deleted ep1
    vi.resetModules();
    localStorage.clear();
    const fakeDeleteAppend = createFakeIndexedDB({
      initial: seedSplit(["ep1"]),
      failReadwrite: true,
    });
    vi.stubGlobal("indexedDB", fakeDeleteAppend.fakeIdb);
    const modD1 = await import("../stores/episodeStore");
    await modD1.waitForEpisodes();
    modD1.useEpisodePanelRuntimeStore.getState().setEpisodes([]);
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);

    fakeDeleteAppend.setAbortReadonly(true);
    vi.resetModules();
    const modD2 = await import("../stores/episodeStore");
    await modD2.waitForEpisodes();
    expect(modD2.useEpisodePanelRuntimeStore.getState().episodes).toEqual([]);

    fakeDeleteAppend.setAbortReadonly(false);
    fakeDeleteAppend.setFailReadwrite(false);
    modD2.useEpisodePanelRuntimeStore.getState().setEpisodes([makeEpisode("fresh")]);
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);

    vi.resetModules();
    const modD3 = await import("../stores/episodeStore");
    await modD3.waitForEpisodes();
    expect(modD3.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.id)).toEqual(["fresh"]);
  });

  it("persists restored previous saved reference (A -> B -> A) and resetEpisodePanelRuntime() during an in-flight save", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    // (a) hydrated listA -> listB (in flight) -> listA
    const fakeA = createFakeIndexedDB({ initial: seedSplit(["ep1"]) });
    vi.stubGlobal("indexedDB", fakeA.fakeIdb);
    const modA = await import("../stores/episodeStore");
    await modA.waitForEpisodes();
    const listA = modA.useEpisodePanelRuntimeStore.getState().episodes;

    fakeA.setDelayReadwrite(true);
    modA.useEpisodePanelRuntimeStore.getState().setEpisodes([...listA, makeEpisode("ep2")]);
    await fakeA.getWriteStarted();

    modA.useEpisodePanelRuntimeStore.getState().setEpisodes(listA);
    fakeA.setDelayReadwrite(false);
    fakeA.releaseWrite();
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(500);
    await waitForMicrotasks();

    expect(JSON.parse(fakeA.data.get(STORE_KEY)!).ids).toEqual(["ep1"]);
    await modA.useEpisodePanelRuntimeStore.persist.rehydrate();
    expect(modA.useEpisodePanelRuntimeStore.getState().episodes.map((e) => e.id)).toEqual(["ep1"]);

    // (b) default empty ref -> [ep1] (in flight) -> resetEpisodePanelRuntime()
    vi.resetModules();
    localStorage.clear();
    const fakeB = createFakeIndexedDB();
    vi.stubGlobal("indexedDB", fakeB.fakeIdb);
    const modB = await import("../stores/episodeStore");
    await modB.waitForEpisodes();
    modB.useEpisodePanelRuntimeStore.getState().setSelectedFolderId("f1");
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);
    expect(JSON.parse(fakeB.data.get(STORE_KEY)!).ids).toEqual([]);

    fakeB.setDelayReadwrite(true);
    modB.useEpisodePanelRuntimeStore.getState().setEpisodes([makeEpisode("ep1")]);
    await fakeB.getWriteStarted();

    modB.useEpisodePanelRuntimeStore.getState().resetEpisodePanelRuntime();
    fakeB.setDelayReadwrite(false);
    fakeB.releaseWrite();
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(500);
    await waitForMicrotasks();

    expect(JSON.parse(fakeB.data.get(STORE_KEY)!).ids).toEqual([]);
    await modB.useEpisodePanelRuntimeStore.persist.rehydrate();
    expect(modB.useEpisodePanelRuntimeStore.getState().episodes).toEqual([]);
  });

  it("invalidates stale marked fallback when localStorage.removeItem throws after confirmed DB save, clear, or removeItem", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    for (const mode of ["save", "clear", "remove"] as const) {
      vi.resetModules();
      localStorage.clear();
      const fake = createFakeIndexedDB({ initial: seedSplit(["ep1"]), failReadwrite: true });
      vi.stubGlobal("indexedDB", fake.fakeIdb);

      const { coalescedPersistStorage } = await import("../utils/episodePersistStorage");
      const storage = coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
      expect((await storage.getItem(STORE_KEY))?.state.episodes.map((e) => e.id)).toEqual(["ep1"]);

      // first write falls back to marked localStorage entry
      storage.setItem(STORE_KEY, {
        state: { episodes: [{ ...makeEpisode("ep1"), displayName: "stale_fallback.mkv" }] },
        version: 0,
      });
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      expect(localStorage.getItem(STORE_KEY)).toContain("stale_fallback.mkv");

      // db recovers, but localStorage.removeItem throws during confirmed write/clear/remove
      fake.setFailReadwrite(false);
      const removeSpy = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
        throw new Error("remove denied");
      });
      if (mode === "remove") {
        await storage.removeItem(STORE_KEY);
      } else {
        const nextEpisodes =
          mode === "clear" ? [] : [{ ...makeEpisode("ep1"), displayName: "newer_db.mkv" }];
        storage.setItem(STORE_KEY, { state: { episodes: nextEpisodes }, version: 0 });
        await waitForMicrotasks();
        await vi.advanceTimersByTimeAsync(400);
      }
      removeSpy.mockRestore();

      vi.resetModules();
      const modNext = await import("../utils/episodePersistStorage");
      const reopened = await modNext
        .coalescedPersistStorage<{ episodes: EpisodeEntry[] }>()
        .getItem(STORE_KEY);
      if (mode === "remove") {
        expect(reopened).toBeNull();
      } else if (mode === "clear") {
        expect(reopened?.state.episodes).toEqual([]);
      } else {
        expect(reopened?.state.episodes.map((e) => e.displayName)).toEqual(["newer_db.mkv"]);
      }
    }
  });

  it("rejects marked fallback with invalid episode clips while preserving legacy id-only records", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    // (a) marked fallback with clips: null or non-object clip elements must not overwrite healthy db
    for (const badClips of [null, "bad", [null]] as const) {
      vi.resetModules();
      localStorage.clear();
      const fake = createFakeIndexedDB({ initial: seedSplit(["ep1"]), failReadwrite: true });
      vi.stubGlobal("indexedDB", fake.fakeIdb);

      const mod1 = await import("../stores/episodeStore");
      await mod1.waitForEpisodes();
      mod1.useEpisodePanelRuntimeStore
        .getState()
        .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "renamed.mkv" })));
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);

      const backup = JSON.parse(localStorage.getItem(STORE_KEY)!);
      backup.state.episodes = [{ id: "ep1", clips: badClips }];
      localStorage.setItem(STORE_KEY, JSON.stringify(backup));

      fake.setFailReadwrite(false);
      vi.resetModules();
      const mod2 = await import("../stores/episodeStore");
      await mod2.waitForEpisodes();
      expect(mod2.useEpisodePanelRuntimeStore.getState().episodes[0].displayName).toBe("ep1.mkv");
      expect(Array.isArray(mod2.useEpisodePanelRuntimeStore.getState().episodes[0].clips)).toBe(true);
    }

    // (b) legacy id-only controls without clips field still hydrate cleanly
    vi.resetModules();
    localStorage.clear();
    const fakeIdOnly = createFakeIndexedDB({ failReadwrite: true });
    vi.stubGlobal("indexedDB", fakeIdOnly.fakeIdb);
    const { coalescedPersistStorage } = await import("../utils/episodePersistStorage");
    const storage = coalescedPersistStorage<{ episodes: { id: string }[] }>();
    storage.setItem(STORE_KEY, { state: { episodes: [{ id: "id_only_ep" }] }, version: 0 });
    await waitForMicrotasks();
    await vi.advanceTimersByTimeAsync(400);

    fakeIdOnly.setFailReadwrite(false);
    vi.resetModules();
    const modIdOnly = await import("../utils/episodePersistStorage");
    const loaded = await modIdOnly
      .coalescedPersistStorage<{ episodes: { id: string }[] }>()
      .getItem(STORE_KEY);
    expect(loaded?.state.episodes).toEqual([{ id: "id_only_ep" }]);
  });

  it("rejects stale marked fallback on restart even when all localStorage access was denied during a confirmed DB save, clear, or remove", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    for (const mode of ["rename", "clear", "remove"] as const) {
      vi.resetModules();
      localStorage.clear();
      const fake = createFakeIndexedDB({ initial: seedSplit(["ep1"]), failReadwrite: true });
      vi.stubGlobal("indexedDB", fake.fakeIdb);

      const { coalescedPersistStorage } = await import("../utils/episodePersistStorage");
      const storage = coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
      expect((await storage.getItem(STORE_KEY))?.state.episodes.map((e) => e.id)).toEqual(["ep1"]);

      // fallback written while indexeddb readwrite fails
      storage.setItem(STORE_KEY, {
        state: { episodes: [{ ...makeEpisode("ep1"), displayName: "stale_backup.mkv" }] },
        version: 0,
      });
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      expect(localStorage.getItem(STORE_KEY)).toContain("stale_backup.mkv");

      // db recovers, but localStorage getItem/setItem/removeItem are all denied during confirmed db commit
      fake.setFailReadwrite(false);
      const deny = () => {
        throw new DOMException("Storage unavailable", "SecurityError");
      };
      const spies = (["getItem", "setItem", "removeItem"] as const).map((method) =>
        vi.spyOn(Storage.prototype, method).mockImplementation(deny)
      );
      if (mode === "remove") {
        await storage.removeItem(STORE_KEY);
      } else {
        const nextEpisodes =
          mode === "clear" ? [] : [{ ...makeEpisode("ep1"), displayName: "confirmed_db.mkv" }];
        storage.setItem(STORE_KEY, { state: { episodes: nextEpisodes }, version: 0 });
        await waitForMicrotasks();
        await vi.advanceTimersByTimeAsync(400);
      }
      for (const spy of spies) spy.mockRestore();

      // stale backup is still sitting in localStorage until next launch
      expect(localStorage.getItem(STORE_KEY)).toContain("stale_backup.mkv");

      // restart sees newer confirmed db revision, rejects and cleans up stale backup
      vi.resetModules();
      const modNext = await import("../utils/episodePersistStorage");
      const reopened = await modNext
        .coalescedPersistStorage<{ episodes: EpisodeEntry[] }>()
        .getItem(STORE_KEY);
      expect(localStorage.getItem(STORE_KEY)).toBeNull();
      if (mode === "remove") {
        expect(reopened).toBeNull();
      } else if (mode === "clear") {
        expect(reopened?.state.episodes).toEqual([]);
      } else {
        expect(reopened?.state.episodes.map((e) => e.displayName)).toEqual(["confirmed_db.mkv"]);
      }
    }
  });

  it("preserves fallback base revision across multi-session full IndexedDB read+write outages until recovery", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    for (const hydrateInOutage of [true, false] as const) {
      vi.resetModules();
      localStorage.clear();
      const fake = createFakeIndexedDB();
      vi.stubGlobal("indexedDB", fake.fakeIdb);

      // session 0: confirmed db save establishes a non-null :rev token in indexeddb
      const mod0 = await import("../utils/episodePersistStorage");
      const s0 = mod0.coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
      s0.setItem(STORE_KEY, {
        state: { episodes: [{ ...makeEpisode("ep1"), displayName: "initial.mkv" }] },
        version: 0,
      });
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      expect(fake.data.get(`${STORE_KEY}:rev`)).toBeTruthy();

      // session 1: hydrates initial (learns rev0), then db write fails -> saves edit1 to localStorage
      vi.resetModules();
      const mod1 = await import("../utils/episodePersistStorage");
      const s1 = mod1.coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
      expect((await s1.getItem(STORE_KEY))?.state.episodes.map((e) => e.displayName)).toEqual([
        "initial.mkv",
      ]);
      fake.setFailReadwrite(true);
      s1.setItem(STORE_KEY, {
        state: { episodes: [{ ...makeEpisode("ep1"), displayName: "edit1.mkv" }] },
        version: 0,
      });
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      expect(localStorage.getItem(STORE_KEY)).toContain("edit1.mkv");

      // session 2: restart during full idb read+write outage, then save edit2 while idb stays down
      fake.setAbortReadonly(true);
      vi.resetModules();
      const mod2 = await import("../utils/episodePersistStorage");
      const s2 = mod2.coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
      if (hydrateInOutage) {
        expect((await s2.getItem(STORE_KEY))?.state.episodes.map((e) => e.displayName)).toEqual([
          "edit1.mkv",
        ]);
      }
      s2.setItem(STORE_KEY, {
        state: { episodes: [{ ...makeEpisode("ep1"), displayName: "edit2.mkv" }] },
        version: 0,
      });
      await waitForMicrotasks();
      await vi.advanceTimersByTimeAsync(400);
      expect(localStorage.getItem(STORE_KEY)).toContain("edit2.mkv");

      // session 3: idb recovers (still holding initial + rev0); edit2 must reconcile and never resurrect initial
      fake.setAbortReadonly(false);
      fake.setFailReadwrite(false);
      vi.resetModules();
      const mod3 = await import("../utils/episodePersistStorage");
      const s3 = mod3.coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
      expect((await s3.getItem(STORE_KEY))?.state.episodes.map((e) => e.displayName)).toEqual([
        "edit2.mkv",
      ]);
      expect(localStorage.getItem(STORE_KEY)).toBeNull();

      // session 4: reads reconciled edit2 directly from indexeddb
      vi.resetModules();
      const mod4 = await import("../utils/episodePersistStorage");
      const s4 = mod4.coalescedPersistStorage<{ episodes: EpisodeEntry[] }>();
      expect((await s4.getItem(STORE_KEY))?.state.episodes.map((e) => e.displayName)).toEqual([
        "edit2.mkv",
      ]);
    }
  });

  it("keeps cold-start marked fallbacks provisional when IndexedDB is temporarily unreadable, protecting newer DB saves and clears across selection and repeated appends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    for (const op of ["selection", "append"] as const) {
      for (const mode of ["save", "clear"] as const) {
        vi.resetModules();
        localStorage.clear();
        const fake = createFakeIndexedDB({ initial: seedSplit(["ep1"]), failReadwrite: true });
        vi.stubGlobal("indexedDB", fake.fakeIdb);

        // session 1: fallback saved during write outage, then confirmed db save/clear happens while localStorage is blocked
        const mod1 = await import("../stores/episodeStore");
        await mod1.waitForEpisodes();
        mod1.useEpisodePanelRuntimeStore
          .getState()
          .setEpisodes((prev) => prev.map((e) => ({ ...e, displayName: "stale_fallback.mkv" })));
        await waitForMicrotasks();
        await vi.advanceTimersByTimeAsync(400);
        expect(localStorage.getItem(STORE_KEY)).toContain("stale_fallback.mkv");

        fake.setFailReadwrite(false);
        const deny = () => {
          throw new DOMException("Storage temporarily unavailable", "SecurityError");
        };
        const spies = (["getItem", "setItem", "removeItem"] as const).map((method) =>
          vi.spyOn(Storage.prototype, method).mockImplementation(deny)
        );
        const committed =
          mode === "save" ? [{ ...makeEpisode("ep1"), displayName: "newer_db.mkv" }] : [];
        mod1.useEpisodePanelRuntimeStore.getState().setEpisodes(committed);
        await waitForMicrotasks();
        await vi.advanceTimersByTimeAsync(400);
        for (const spy of spies) spy.mockRestore();

        // session 2: cold start while indexeddb reads are temporarily aborted -> hydrates stale fallback provisionally
        fake.setAbortReadonly(true);
        vi.resetModules();
        const mod2 = await import("../stores/episodeStore");
        await mod2.waitForEpisodes();
        fake.setAbortReadonly(false);

        if (op === "selection") {
          // selection-only update after db recovers must not overwrite newer db save or clear
          mod2.useEpisodePanelRuntimeStore.getState().setSelectedEpisodeId(null);
          await waitForMicrotasks();
          await vi.advanceTimersByTimeAsync(400);
        } else {
          // successive appends must merge onto newer db state and never resurrect untouched stale entries
          mod2.useEpisodePanelRuntimeStore
            .getState()
            .setEpisodes((prev) => [...prev, makeEpisode("added_1")]);
          await waitForMicrotasks();
          await vi.advanceTimersByTimeAsync(400);
          mod2.useEpisodePanelRuntimeStore
            .getState()
            .setEpisodes((prev) => [...prev, makeEpisode("added_2")]);
          await waitForMicrotasks();
          await vi.advanceTimersByTimeAsync(400);
        }

        // session 3: verify persisted db state
        vi.resetModules();
        const mod3 = await import("../stores/episodeStore");
        await mod3.waitForEpisodes();
        const actualNames = mod3.useEpisodePanelRuntimeStore
          .getState()
          .episodes.map((e) => e.displayName);
        if (op === "selection") {
          expect(actualNames).toEqual(mode === "save" ? ["newer_db.mkv"] : []);
        } else {
          expect(actualNames).toEqual(
            mode === "save"
              ? ["newer_db.mkv", "added_1.mkv", "added_2.mkv"]
              : ["added_1.mkv", "added_2.mkv"]
          );
        }
      }
    }
  });
});
