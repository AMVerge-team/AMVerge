import type { PersistStorage, StateStorage, StorageValue } from "zustand/middleware";

// the episode list lives in indexeddb : localstorage caps at ~5 mb, which a big library outgrows
const DB_NAME = "amverge_persist_v1";
const STORE_NAME = "zustand";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error("Failed to open IndexedDB"));
    };
    request.onblocked = () => {
      dbPromise = null;
      reject(new Error("IndexedDB open blocked"));
    };
  });

  return dbPromise;
}

function normalizeLegacyPayload(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && !parsed.state && Array.isArray(parsed.episodes)) {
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

async function readFromDb(name: string): Promise<string | null> {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(name);

    request.onsuccess = () => {
      const value = request.result;
      resolve(typeof value === "string" ? value : null);
    };
    request.onerror = () => reject(request.error ?? new Error("Failed to read persist value"));
  });
}

async function writeToDb(name: string, value: string): Promise<void> {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to write persist value"));

    const store = tx.objectStore(STORE_NAME);
    store.put(value, name);
  });
}

async function removeFromDb(name: string): Promise<void> {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to remove persist value"));

    const store = tx.objectStore(STORE_NAME);
    store.delete(name);
  });
}

export const episodePersistStorage: StateStorage = {
  getItem: async (name) => {
    try {
      const fromDb = await readFromDb(name);
      if (fromDb !== null) {
        return fromDb;
      }
    } catch (error) {
      console.warn("[episodePersistStorage] IndexedDB read failed, falling back to localStorage.", error);
    }

    const legacy = localStorage.getItem(name);
    if (!legacy) return null;

    const normalized = normalizeLegacyPayload(legacy);

    // an episode list from before this lived in localstorage; it moves over on first read
    try {
      await writeToDb(name, normalized);
    } catch (error) {
      console.warn("[episodePersistStorage] IndexedDB migration write failed, keeping localStorage payload.", error);
    }

    return normalized;
  },

  setItem: async (name, value) => {
    try {
      await writeToDb(name, value);
      localStorage.removeItem(name);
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
    localStorage.removeItem(name);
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

async function readEpisodes(name: string, ids: string[]): Promise<StoredEpisode[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, "readonly");
  const store = tx.objectStore(STORE_NAME);
  const values: (string | undefined)[] = new Array(ids.length);
  ids.forEach((id, i) => {
    const request = store.get(episodeKey(name, id));
    request.onsuccess = () => (values[i] = typeof request.result === "string" ? request.result : undefined);
  });
  await txDone(tx);
  const episodes: StoredEpisode[] = [];
  for (const raw of values) {
    if (!raw) continue;
    try {
      episodes.push(JSON.parse(raw) as StoredEpisode);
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
  const db = await openDb();
  const tx = db.transaction(STORE_NAME, "readwrite");
  const store = tx.objectStore(STORE_NAME);
  for (const [key, value] of serialized) store.put(value, key);
  for (const id of removedIds) store.delete(episodeKey(name, id));
  store.put(JSON.stringify(index), name);
  await txDone(tx);
  localStorage.removeItem(name);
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
  // incremented on removeItem so an in-flight write can never resurrect cleared episodes
  let generation = 0;

  const write = async (name: string, value: StorageValue<S>, gen: number): Promise<boolean> => {
    if (gen !== generation) return false;
    const episodes = value.state.episodes;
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
        await episodePersistStorage.setItem(name, JSON.stringify(value));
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
      const raw = await episodePersistStorage.getItem(name);
      if (!raw) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        console.warn("[episodePersistStorage] corrupt persisted payload, resetting to empty.", error);
        return null;
      }
      if ((parsed as Partial<SplitIndex>)?.layout === SPLIT_LAYOUT) {
        const index = parsed as SplitIndex;
        const episodes = await readEpisodes(name, Array.isArray(index.ids) ? index.ids : []);
        written = new Map(episodes.map((ep) => [ep.id, ep]));
        lastList = episodes;
        return { state: { episodes } as S, version: index.version };
      }
      // a whole-list save (older builds, v1): written out split on the next save, since nothing is recorded yet
      const legacy = parsed as StorageValue<S>;
      lastList = undefined;
      written = new Map();
      return legacy;
    },
    setItem: (name, value) => {
      if (value.state.episodes === lastList && !pending) return;
      pending = { name, value };
      if (cooldown === null) void flush();
    },
    removeItem: async (name) => {
      generation += 1;
      activeRemoves += 1;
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
    const db = await openDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(episodeKeyRange(name));
    await txDone(tx);
  } catch (error) {
    console.warn("[episodePersistStorage] per-episode delete failed.", error);
  }
  await episodePersistStorage.removeItem(name);
}
