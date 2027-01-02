import type { PersistStorage, StateStorage, StorageValue } from "zustand/middleware";

// the episode list lives in indexeddb : localstorage caps at ~5 mb, which a big library outgrows
const DB_NAME = "amverge_persist_v1";
const STORE_NAME = "zustand";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  let request: IDBOpenDBRequest;
  try {
    request = indexedDB.open(DB_NAME, 1);
  } catch (error) {
    return Promise.reject(error);
  }

  const pendingDb = new Promise<IDBDatabase>((resolve, reject) => {
    const clearIfCurrent = () => {
      if (dbPromise === pendingDb) dbPromise = null;
    };

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      try {
        db.onclose = clearIfCurrent;
        db.onversionchange = () => {
          clearIfCurrent();
          try {
            db.close();
          } catch {
            // ignore close failures on a retiring connection
          }
        };
      } catch {
        // tolerate minimal db stubs without writable event properties
      }
      resolve(db);
    };
    request.onerror = () => {
      clearIfCurrent();
      reject(request.error ?? new Error("Failed to open IndexedDB"));
    };
    request.onblocked = () => {
      clearIfCurrent();
      reject(new Error("IndexedDB open blocked"));
    };
  });

  dbPromise = pendingDb;
  return pendingDb;
}

async function openTransaction(mode: IDBTransactionMode): Promise<IDBTransaction> {
  const hadCachedHandle = dbPromise !== null;
  const db = await openDb();
  try {
    return db.transaction(STORE_NAME, mode);
  } catch (error) {
    dbPromise = null;
    if (!hadCachedHandle) throw error;
    const freshDb = await openDb();
    try {
      return freshDb.transaction(STORE_NAME, mode);
    } catch (retryError) {
      dbPromise = null;
      throw retryError;
    }
  }
}

function safeRemoveLocalStorage(name: string): void {
  try {
    localStorage.removeItem(name);
  } catch {
    // ignore restricted localstorage cleanup failures
  }
}

function normalizeLegacyPayload(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && !parsed.state && Array.isArray(parsed.episodes)) {
      return JSON.stringify({
        state: { episodes: parsed.episodes },
        version: 0,
      });
    }
  } catch {
    // return the payload unmodified if legacy normalization fails
  }

  return raw;
}

function isValidLegacyPayload(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parseLegacyPayload(parsed) !== null;
  } catch {
    return false;
  }
}

async function readFromDb(name: string): Promise<string | null> {
  const tx = await openTransaction("readonly");

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(name);

    request.onsuccess = () => {
      const value = request.result;
      finish(() => resolve(typeof value === "string" ? value : null));
    };
    request.onerror = () => finish(() => reject(request.error ?? new Error("Failed to read persist value")));
    tx.onerror = () => finish(() => reject(tx.error ?? new Error("Failed to read persist value")));
    tx.onabort = () => finish(() => reject(tx.error ?? new Error("IndexedDB read transaction aborted")));
  });
}

async function writeToDb(name: string, value: string): Promise<void> {
  const tx = await openTransaction("readwrite");

  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to write persist value"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write transaction aborted"));

    const store = tx.objectStore(STORE_NAME);
    store.put(value, name);
  });
}

async function removeFromDb(name: string): Promise<void> {
  const tx = await openTransaction("readwrite");

  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to remove persist value"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB remove transaction aborted"));

    const store = tx.objectStore(STORE_NAME);
    store.delete(name);
  });
}

type DbReadResult =
  | { status: "found"; value: string }
  | { status: "missing" }
  | { status: "error"; error: unknown };

async function readDbRecord(name: string): Promise<DbReadResult> {
  try {
    const value = await readFromDb(name);
    return value !== null ? { status: "found", value } : { status: "missing" };
  } catch (error) {
    return { status: "error", error };
  }
}

async function readRawItem(name: string): Promise<{ raw: string | null; readFailed: boolean }> {
  const dbResult = await readDbRecord(name);
  if (dbResult.status === "found") {
    return { raw: dbResult.value, readFailed: false };
  }

  const idbReadFailed = dbResult.status === "error" && typeof indexedDB !== "undefined";
  if (dbResult.status === "error") {
    console.warn("[episodePersistStorage] IndexedDB read failed, falling back to localStorage.", dbResult.error);
  }

  let legacy: string | null = null;
  try {
    legacy = localStorage.getItem(name);
  } catch (error) {
    console.warn("[episodePersistStorage] localStorage read failed.", error);
    return { raw: null, readFailed: true };
  }
  if (!legacy) return { raw: null, readFailed: idbReadFailed };

  const normalized = normalizeLegacyPayload(legacy);

  // only migrate a valid legacy localstorage copy when indexeddb is confirmed empty, never after a read error
  if (dbResult.status === "missing" && isValidLegacyPayload(normalized)) {
    try {
      await writeToDb(name, normalized);
    } catch (error) {
      console.warn("[episodePersistStorage] IndexedDB migration write failed, keeping localStorage payload.", error);
    }
  }

  return { raw: normalized, readFailed: idbReadFailed };
}

export const episodePersistStorage: StateStorage = {
  getItem: async (name) => (await readRawItem(name)).raw,

  setItem: async (name, value) => {
    try {
      await writeToDb(name, value);
      safeRemoveLocalStorage(name);
      return;
    } catch (error) {
      console.warn("[episodePersistStorage] IndexedDB write failed, falling back to localStorage.", error);
    }

    localStorage.setItem(name, value);
  },

  removeItem: async (name) => {
    try {
      await removeFromDb(name);
    } catch (error) {
      console.warn("[episodePersistStorage] IndexedDB delete failed, continuing localStorage cleanup.", error);
    }
    safeRemoveLocalStorage(name);
  },
};

// a burst (an import patches the list every frame) waits this long after a write before the next
const BURST_GAP_MS = 300;

// split layout: the list key holds only the ordered ids, each episode sits under its own key
const SPLIT_LAYOUT = 2;
const episodeKey = (name: string, id: string) => `${name}:ep:${id}`;
const episodeKeyRange = (name: string) => IDBKeyRange.bound(`${name}:ep:`, `${name}:ep:￿`);

type SplitIndex = { layout: typeof SPLIT_LAYOUT; ids: string[]; version?: number };
type StoredEpisode = { id: string };

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function isStoredEpisode(value: unknown): value is StoredEpisode {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Partial<StoredEpisode>).id === "string" &&
    (value as StoredEpisode).id.length > 0
  );
}

function sanitizeEpisodeList(list: unknown[]): StoredEpisode[] {
  const episodes: StoredEpisode[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (!isStoredEpisode(entry) || seen.has(entry.id)) {
      console.warn("[episodePersistStorage] skipping malformed persisted episode entry.");
      continue;
    }
    seen.add(entry.id);
    episodes.push(entry);
  }
  return episodes;
}

async function readEpisodes(name: string, rawIds: unknown[]): Promise<StoredEpisode[]> {
  const ids: string[] = [];
  const seenIds = new Set<string>();
  for (const id of rawIds) {
    if (typeof id !== "string" || id.length === 0 || seenIds.has(id)) continue;
    seenIds.add(id);
    ids.push(id);
  }
  if (ids.length === 0) return [];

  const tx = await openTransaction("readonly");
  const store = tx.objectStore(STORE_NAME);
  const values: (string | undefined)[] = new Array(ids.length);
  ids.forEach((id, i) => {
    const request = store.get(episodeKey(name, id));
    request.onsuccess = () => (values[i] = typeof request.result === "string" ? request.result : undefined);
  });
  await txDone(tx);
  const episodes: StoredEpisode[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    const raw = values[i];
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isStoredEpisode(parsed) || parsed.id !== ids[i]) {
        console.warn("[episodePersistStorage] skipping malformed persisted episode entry.", ids[i]);
        continue;
      }
      episodes.push(parsed);
    } catch (error) {
      console.warn("[episodePersistStorage] skipping corrupt persisted episode entry.", error);
    }
  }
  return episodes;
}

// one transaction: the changed episodes, the removed ones, and the id list land together or not at all
async function writeSplit(
  name: string,
  index: SplitIndex,
  changed: StoredEpisode[],
  removedIds: string[]
): Promise<void> {
  const serialized = changed.map((ep) => [episodeKey(name, ep.id), JSON.stringify(ep)] as const);
  const tx = await openTransaction("readwrite");
  const store = tx.objectStore(STORE_NAME);
  for (const [key, value] of serialized) store.put(value, key);
  for (const id of removedIds) store.delete(episodeKey(name, id));
  store.put(JSON.stringify(index), name);
  await txDone(tx);
  safeRemoveLocalStorage(name);
}

type RecoveryReadResult =
  | { status: "ok"; episodes: StoredEpisode[]; fromSplit: boolean }
  | { status: "error" };

type EpisodeReadResult<S extends { episodes: StoredEpisode[] }> =
  | { status: "ok"; value: StorageValue<S> | null; fromSplit: boolean }
  | { status: "fallback"; value: StorageValue<S> }
  | { status: "error" };

function parseLegacyPayload<S extends { episodes: StoredEpisode[] }>(
  parsed: unknown
): StorageValue<S> | null {
  const legacy = parsed as Partial<StorageValue<S>> | null;
  if (
    !legacy ||
    typeof legacy !== "object" ||
    Array.isArray(legacy) ||
    !legacy.state ||
    typeof legacy.state !== "object" ||
    !Array.isArray((legacy.state as Partial<S>).episodes)
  ) {
    return null;
  }
  const episodes = sanitizeEpisodeList((legacy.state as S).episodes);
  return {
    state: { episodes } as S,
    version: typeof legacy.version === "number" ? legacy.version : undefined,
  };
}

function mergeEpisodes(
  prior: StoredEpisode[],
  current: StoredEpisode[],
  fallbackEntries: Map<string, StoredEpisode>
): StoredEpisode[] {
  if (prior.length === 0) return current;
  const currentById = new Map(current.map((ep) => [ep.id, ep]));
  const merged: StoredEpisode[] = [];
  const seen = new Set<string>();
  for (const ep of prior) {
    if (seen.has(ep.id)) continue;
    seen.add(ep.id);
    const cur = currentById.get(ep.id);
    if (fallbackEntries.has(ep.id)) {
      // visible fallback item: honor deletion, preserve db record if unchanged, keep explicit user edits
      if (!cur) continue;
      merged.push(cur === fallbackEntries.get(ep.id) ? ep : cur);
    } else {
      merged.push(cur ?? ep);
    }
  }
  for (const ep of current) {
    if (seen.has(ep.id)) continue;
    seen.add(ep.id);
    merged.push(ep);
  }
  return merged;
}

// bounded read-only probe of indexeddb before writing after a failed hydration
async function recoverPersistedEpisodes(name: string): Promise<RecoveryReadResult> {
  const dbResult = await readDbRecord(name);
  if (dbResult.status === "error") return { status: "error" };
  if (dbResult.status === "missing") return { status: "ok", episodes: [], fromSplit: false };

  let parsed: unknown;
  try {
    parsed = JSON.parse(dbResult.value);
  } catch (error) {
    console.warn("[episodePersistStorage] corrupt persisted payload during recovery.", error);
    return { status: "ok", episodes: [], fromSplit: false };
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed as Partial<SplitIndex>).layout === SPLIT_LAYOUT) {
    const index = parsed as SplitIndex;
    try {
      const episodes = await readEpisodes(name, Array.isArray(index.ids) ? index.ids : []);
      return { status: "ok", episodes, fromSplit: true };
    } catch (error) {
      console.warn("[episodePersistStorage] split recovery read failed.", error);
      return { status: "error" };
    }
  }

  const legacy = parseLegacyPayload<{ episodes: StoredEpisode[] }>(parsed);
  if (!legacy) {
    console.warn("[episodePersistStorage] malformed persisted payload during recovery.");
    return { status: "ok", episodes: [], fromSplit: false };
  }
  return { status: "ok", episodes: legacy.state.episodes, fromSplit: false };
}

async function readPersisted<S extends { episodes: StoredEpisode[] }>(
  name: string
): Promise<EpisodeReadResult<S>> {
  let raw: string | null;
  let rawReadFailed = false;
  try {
    const result = await readRawItem(name);
    raw = result.raw;
    rawReadFailed = result.readFailed;
  } catch (error) {
    console.warn("[episodePersistStorage] persisted payload read failed, keeping storage untouched.", error);
    return { status: "error" };
  }
  if (!raw) {
    return rawReadFailed ? { status: "error" } : { status: "ok", value: null, fromSplit: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn("[episodePersistStorage] corrupt persisted payload, resetting to empty.", error);
    return rawReadFailed ? { status: "error" } : { status: "ok", value: null, fromSplit: false };
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed as Partial<SplitIndex>).layout === SPLIT_LAYOUT) {
    const index = parsed as SplitIndex;
    try {
      const episodes = await readEpisodes(name, Array.isArray(index.ids) ? index.ids : []);
      return {
        status: "ok",
        value: { state: { episodes } as S, version: typeof index.version === "number" ? index.version : undefined },
        fromSplit: true,
      };
    } catch (error) {
      console.warn("[episodePersistStorage] split episode read failed, keeping storage untouched.", error);
      return { status: "error" };
    }
  }
  // a whole-list save (older builds, v1): written out split on the next save, since nothing is recorded yet
  const legacy = parseLegacyPayload<S>(parsed);
  if (!legacy) {
    console.warn("[episodePersistStorage] malformed persisted payload, resetting to empty.");
    return rawReadFailed ? { status: "error" } : { status: "ok", value: null, fromSplit: false };
  }
  if (rawReadFailed) {
    return { status: "fallback", value: legacy };
  }
  return { status: "ok", value: legacy, fromSplit: false };
}

/**
 * the episode list saved one episode per key, only the episodes that changed, one write at a time: a single
 * blob meant every update (even selecting an episode) stringified the whole library, and an import rewrote it every frame
 */
export function coalescedPersistStorage<S extends { episodes: StoredEpisode[] }>(): PersistStorage<S> {
  // what is on disk, by reference: an unchanged episode keeps its object, so it is skipped
  let lastList: unknown = undefined;
  let written = new Map<string, StoredEpisode>();
  let pending: { name: string; value: StorageValue<S> } | null = null;
  let writing = false;
  let activeRemoves = 0;
  let inFlightFlush: Promise<void> | null = null;
  let inFlightRemove: Promise<void> | null = null;
  let cooldown: number | null = null;
  // tracks an unconfirmed indexeddb read so writes recover unseen episodes instead of clobbering them
  let needsRecovery = false;
  let recoveryComplete = false;
  let unseenPrior: StoredEpisode[] = [];
  let fallbackEntries = new Map<string, StoredEpisode>();
  let failedRecoveryList: unknown = undefined;
  // incremented on removeItem so an in-flight write can never resurrect cleared episodes
  let generation = 0;

  const write = async (name: string, value: StorageValue<S>, gen: number): Promise<boolean> => {
    if (gen !== generation) return false;
    if (needsRecovery && !recoveryComplete) {
      const recovered = await recoverPersistedEpisodes(name);
      if (gen !== generation) return false;
      if (recovered.status === "error") {
        failedRecoveryList = value.state.episodes;
        console.warn("[episodePersistStorage] skipping write while persisted library remains unreadable.");
        return false;
      }
      failedRecoveryList = undefined;
      if (recovered.episodes.length === 0) {
        needsRecovery = false;
        recoveryComplete = false;
        unseenPrior = [];
        fallbackEntries = new Map();
        written = new Map();
      } else {
        unseenPrior = recovered.episodes;
        recoveryComplete = true;
        written = recovered.fromSplit
          ? new Map(recovered.episodes.map((ep) => [ep.id, ep]))
          : new Map();
      }
    }
    const episodes =
      unseenPrior.length > 0
        ? mergeEpisodes(unseenPrior, value.state.episodes, fallbackEntries)
        : value.state.episodes;
    const changed = episodes.filter((ep) => written.get(ep.id) !== ep);
    const keep = new Set(episodes.map((ep) => ep.id));
    const removedIds = [...written.keys()].filter((id) => !keep.has(id));
    try {
      await writeSplit(name, { layout: SPLIT_LAYOUT, ids: episodes.map((ep) => ep.id), version: value.version }, changed, removedIds);
      if (gen !== generation) return false;
      written = new Map(episodes.map((ep) => [ep.id, ep]));
      return true;
    } catch (error) {
      if (gen !== generation) return false;
      // no indexeddb: the old whole-list save, which falls back to localstorage
      console.warn("[episodePersistStorage] split write failed, saving the whole list.", error);
      written = new Map();
      try {
        const payload: StorageValue<S> =
          episodes === value.state.episodes
            ? value
            : { ...value, state: { ...value.state, episodes } };
        await episodePersistStorage.setItem(name, JSON.stringify(payload));
        return gen === generation;
      } catch (fallbackErr) {
        console.warn("[episodePersistStorage] fallback persistence write failed.", fallbackErr);
        return false;
      }
    }
  };

  const scheduleCooldown = () => {
    if (cooldown !== null) return;
    cooldown = window.setTimeout(() => {
      cooldown = null;
      void flush();
    }, BURST_GAP_MS);
  };

  const flush = async () => {
    if (writing || activeRemoves > 0 || !pending) return;
    writing = true;
    const { name, value } = pending;
    pending = null;
    const gen = generation;
    const run = (async () => {
      try {
        const ok = await write(name, value, gen);
        if (ok && gen === generation) {
          lastList = value.state.episodes;
        }
      } finally {
        writing = false;
        inFlightFlush = null;
        if (activeRemoves === 0) {
          if (gen === generation) {
            // changes during the gap wait and go out together as the newest state
            scheduleCooldown();
          } else if (pending !== null) {
            void flush();
          }
        }
      }
    })();
    inFlightFlush = run;
    await run;
  };

  return {
    getItem: async (name) => {
      const result = await readPersisted<S>(name);
      if (result.status === "ok") {
        needsRecovery = false;
        recoveryComplete = false;
        unseenPrior = [];
        fallbackEntries = new Map();
        failedRecoveryList = undefined;
        if (result.value === null) {
          lastList = undefined;
          written = new Map();
          return null;
        }
        if (result.fromSplit) {
          written = new Map(result.value.state.episodes.map((ep) => [ep.id, ep]));
          lastList = result.value.state.episodes;
        } else {
          lastList = undefined;
          written = new Map();
        }
        return result.value;
      }

      // preserve an already-hydrated library if a later restore read fails
      if (lastList !== undefined && !needsRecovery) {
        return null;
      }

      needsRecovery = true;
      recoveryComplete = false;
      unseenPrior = [];
      failedRecoveryList = undefined;
      if (result.status === "fallback") {
        lastList = result.value.state.episodes;
        fallbackEntries = new Map(result.value.state.episodes.map((ep) => [ep.id, ep]));
        return result.value;
      }
      return null;
    },
    setItem: (name, value) => {
      if (needsRecovery && lastList === undefined && value.state.episodes.length === 0) return;
      if (needsRecovery && !recoveryComplete && value.state.episodes === failedRecoveryList && !pending) return;
      if (value.state.episodes === lastList && !pending) return;
      pending = { name, value };
      if (cooldown === null) void flush();
    },
    removeItem: async (name) => {
      generation += 1;
      activeRemoves += 1;
      needsRecovery = false;
      recoveryComplete = false;
      unseenPrior = [];
      fallbackEntries = new Map();
      failedRecoveryList = undefined;
      if (cooldown !== null) {
        window.clearTimeout(cooldown);
        cooldown = null;
      }
      pending = null;
      lastList = undefined;
      written = new Map();
      const prevRemove = inFlightRemove;
      const removeRun = (async () => {
        if (prevRemove) {
          await prevRemove.catch(() => {});
        }
        if (inFlightFlush) {
          await inFlightFlush.catch(() => {});
        }
        await removeSplit(name);
      })();
      inFlightRemove = removeRun;
      try {
        await removeRun;
      } finally {
        activeRemoves -= 1;
        if (activeRemoves === 0) {
          inFlightRemove = null;
          if (pending !== null && cooldown === null) {
            void flush();
          }
        }
      }
    },
  };
}

/** deletes the list key and every per-episode key */
export async function removeSplit(name: string): Promise<void> {
  try {
    const tx = await openTransaction("readwrite");
    tx.objectStore(STORE_NAME).delete(episodeKeyRange(name));
    await txDone(tx);
  } catch (error) {
    console.warn("[episodePersistStorage] per-episode delete failed.", error);
  }
  await episodePersistStorage.removeItem(name);
}
