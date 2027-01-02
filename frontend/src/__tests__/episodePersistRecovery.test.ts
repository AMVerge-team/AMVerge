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
  delayDelete?: boolean;
};

function createFakeIndexedDB(options: FakeIdbOptions = {}) {
  const data = new Map<string, string>(Object.entries(options.initial ?? {}));
  const writes: string[] = [];
  let openAttempts = 0;
  let txAttempts = 0;
  let closed = false;
  let abortReadonly = options.abortReadonly ?? false;
  let lastDb: Record<string, unknown> | null = null;
  let releasePendingDelete: (() => void) | null = null;
  let markDeleteStarted: (() => void) | null = null;
  const deleteStarted = new Promise<void>((resolve) => {
    markDeleteStarted = resolve;
  });

  const makeStore = (
    tx: {
      error: Error | null;
      oncomplete: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
    },
    shouldAbort: boolean
  ) => {
    const reqs: Array<() => void> = [];
    let hasDelayedDelete = false;
    const finishTx = () => {
      if (shouldAbort) {
        tx.error = new Error("Simulated IndexedDB transaction abort");
        tx.onabort?.();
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
          const tx = {
            error: null as Error | null,
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore: () => store,
          };
          const store = makeStore(tx, shouldAbort);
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
