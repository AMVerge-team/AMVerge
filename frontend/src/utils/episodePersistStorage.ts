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

// explicit markers written inside the single atomic localstorage fallback json after an indexeddb write failure
const LOCAL_FALLBACK_MARKER = "__amvergeLocalFallback";
const LOCAL_FALLBACK_BASE_REV = "__amvergeFallbackBaseRev";
// companion indexeddb key storing the latest confirmed db commit revision without altering SplitIndex shape
const dbRevKey = (name: string) => `${name}:rev`;

let commitRevCounter = 0;
const knownDbRev = new Map<string, string | null>();

function nextCommitRev(): string {
  commitRevCounter += 1;
  return `${Date.now().toString(36)}-${commitRevCounter}-${Math.random().toString(36).slice(2, 10)}`;
}

function safeRemoveLocalStorage(name: string): void {
  try {
    localStorage.removeItem(name);
    return;
  } catch {
    // overwrite any remaining entry so a stale fallback marker cannot outlive a confirmed db write or clear
  }
  try {
    const existing = readLocalStorageRaw(name);
    if (existing.ok && existing.value === null) return;
    localStorage.setItem(name, "");
  } catch {
    // ignore restricted localstorage cleanup failures
  }
}

function readLocalStorageRaw(
  name: string
): { ok: true; value: string | null } | { ok: false; error: unknown } {
  try {
    return { ok: true, value: localStorage.getItem(name) };
  } catch (error) {
    return { ok: false, error };
  }
}

function markLocalFallbackValue(value: string, baseRev: string | null): string {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return JSON.stringify({
        ...(parsed as Record<string, unknown>),
        [LOCAL_FALLBACK_MARKER]: true,
        [LOCAL_FALLBACK_BASE_REV]: baseRev,
      });
    }
  } catch {
    // leave non-json values unmodified
  }
  return value;
}

type LocalFallbackInspection =
  | { marked: false }
  | { marked: true; valid: true; clean: string; baseRev: string | null }
  | { marked: true; valid: false };

// validates the full marked fallback payload before letting it supersede valid indexeddb data
function inspectLocalFallback(raw: string): LocalFallbackInspection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { marked: false };
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as Record<string, unknown>)[LOCAL_FALLBACK_MARKER] !== true
  ) {
    return { marked: false };
  }

  const record = parsed as Record<string, unknown>;
  const state = record.state;
  if (
    !state ||
    typeof state !== "object" ||
    Array.isArray(state) ||
    !Array.isArray((state as Record<string, unknown>).episodes)
  ) {
    return { marked: true, valid: false };
  }
  if (record.version !== undefined && typeof record.version !== "number") {
    return { marked: true, valid: false };
  }
  const rawBaseRev = record[LOCAL_FALLBACK_BASE_REV];
  if (rawBaseRev !== undefined && rawBaseRev !== null && typeof rawBaseRev !== "string") {
    return { marked: true, valid: false };
  }
  const baseRev = typeof rawBaseRev === "string" && rawBaseRev.length > 0 ? rawBaseRev : null;

  const episodes = (state as { episodes: unknown[] }).episodes;
  const seen = new Set<string>();
  for (const entry of episodes) {
    if (!isStoredEpisode(entry) || seen.has(entry.id)) {
      return { marked: true, valid: false };
    }
    seen.add(entry.id);
  }

  const cleanRecord = { ...record };
  delete cleanRecord[LOCAL_FALLBACK_MARKER];
  delete cleanRecord[LOCAL_FALLBACK_BASE_REV];
  return { marked: true, valid: true, clean: JSON.stringify(cleanRecord), baseRev };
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

async function readDbEntry(name: string): Promise<{ value: string | null; rev: string | null }> {
  const tx = await openTransaction("readonly");

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const store = tx.objectStore(STORE_NAME);
    let value: string | null = null;
    let rev: string | null = null;
    let valueDone = false;
    let revDone = false;
    let txDoneFlag = false;
    const maybeResolve = () => {
      if (valueDone && revDone && txDoneFlag) {
        finish(() => resolve({ value, rev }));
      }
    };

    const valueReq = store.get(name);
    valueReq.onsuccess = () => {
      value = typeof valueReq.result === "string" ? valueReq.result : null;
      valueDone = true;
      maybeResolve();
    };
    valueReq.onerror = () => finish(() => reject(valueReq.error ?? new Error("Failed to read persist value")));

    const revReq = store.get(dbRevKey(name));
    revReq.onsuccess = () => {
      rev = typeof revReq.result === "string" && revReq.result.length > 0 ? revReq.result : null;
      revDone = true;
      maybeResolve();
    };
    revReq.onerror = () => finish(() => reject(revReq.error ?? new Error("Failed to read persist revision")));

    tx.oncomplete = () => {
      txDoneFlag = true;
      maybeResolve();
    };
    tx.onerror = () => finish(() => reject(tx.error ?? new Error("Failed to read persist value")));
    tx.onabort = () => finish(() => reject(tx.error ?? new Error("IndexedDB read transaction aborted")));
  });
}

async function writeToDb(name: string, value: string): Promise<void> {
  const tx = await openTransaction("readwrite");
  const rev = nextCommitRev();

  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to write persist value"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write transaction aborted"));

    const store = tx.objectStore(STORE_NAME);
    store.put(value, name);
    store.put(rev, dbRevKey(name));
  });
  knownDbRev.set(name, rev);
}

async function removeFromDb(name: string): Promise<void> {
  const tx = await openTransaction("readwrite");
  const rev = nextCommitRev();

  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to remove persist value"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB remove transaction aborted"));

    const store = tx.objectStore(STORE_NAME);
    store.delete(name);
    store.put(rev, dbRevKey(name));
  });
  knownDbRev.set(name, rev);
}

type DbReadResult =
  | { status: "found"; value: string; rev: string | null }
  | { status: "missing"; rev: string | null }
  | { status: "error"; error: unknown };

async function readDbRecord(name: string): Promise<DbReadResult> {
  try {
    const { value, rev } = await readDbEntry(name);
    knownDbRev.set(name, rev);
    return value !== null ? { status: "found", value, rev } : { status: "missing", rev };
  } catch (error) {
    return { status: "error", error };
  }
}

type RawReadResult = {
  raw: string | null;
  readFailed: boolean;
  provisionalBaseRev?: string | null;
};

async function readRawItem(name: string): Promise<RawReadResult> {
  const localRead = readLocalStorageRaw(name);
  const localFallback =
    localRead.ok && localRead.value !== null ? inspectLocalFallback(localRead.value) : null;
  if (localFallback?.marked && !localFallback.valid) {
    console.warn("[episodePersistStorage] ignoring malformed localStorage fallback payload.");
  }

  const dbResult = await readDbRecord(name);

  if (localFallback?.marked && localFallback.valid) {
    if (dbResult.status === "error") {
      knownDbRev.set(name, localFallback.baseRev);
      return {
        raw: localFallback.clean,
        readFailed: false,
        provisionalBaseRev: localFallback.baseRev,
      };
    }
    if (localFallback.baseRev === dbResult.rev) {
      // no confirmed db write or clear occurred after this fallback: reconcile it back to indexeddb
      try {
        await writeToDb(name, localFallback.clean);
        safeRemoveLocalStorage(name);
      } catch (error) {
        console.warn("[episodePersistStorage] IndexedDB fallback reconciliation failed, keeping localStorage fallback.", error);
      }
      return { raw: localFallback.clean, readFailed: false };
    }
    // a confirmed db write or clear advanced the db revision after this fallback: discard stale backup
    safeRemoveLocalStorage(name);
    return dbResult.status === "found"
      ? { raw: dbResult.value, readFailed: false }
      : { raw: null, readFailed: false };
  }

  if (dbResult.status === "found") {
    return { raw: dbResult.value, readFailed: false };
  }

  const idbReadFailed = dbResult.status === "error" && typeof indexedDB !== "undefined";
  if (dbResult.status === "error") {
    console.warn("[episodePersistStorage] IndexedDB read failed, falling back to localStorage.", dbResult.error);
  }

  if (!localRead.ok) {
    console.warn("[episodePersistStorage] localStorage read failed.", localRead.error);
    return { raw: null, readFailed: true };
  }
  const legacy = localRead.value;
  if (!legacy) return { raw: null, readFailed: idbReadFailed };
  if (localFallback?.marked) {
    // malformed marked fallback must never become authoritative empty or migrate into indexeddb
    return { raw: null, readFailed: idbReadFailed };
  }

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

function resolveFallbackBaseRev(name: string): string | null {
  if (knownDbRev.has(name)) {
    return knownDbRev.get(name) ?? null;
  }
  const existing = readLocalStorageRaw(name);
  if (existing.ok && existing.value !== null) {
    const inspected = inspectLocalFallback(existing.value);
    if (inspected.marked && inspected.valid) {
      knownDbRev.set(name, inspected.baseRev);
      return inspected.baseRev;
    }
  }
  return null;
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

    localStorage.setItem(name, markLocalFallbackValue(value, resolveFallbackBaseRev(name)));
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
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  if (typeof entry.id !== "string" || entry.id.length === 0) {
    return false;
  }
  if (entry.clips !== undefined) {
    if (
      !Array.isArray(entry.clips) ||
      entry.clips.some((clip) => clip === null || typeof clip !== "object" || Array.isArray(clip))
    ) {
      return false;
    }
  }
  if (entry.displayName !== undefined && typeof entry.displayName !== "string") {
    return false;
  }
  if (entry.videoPath !== undefined && typeof entry.videoPath !== "string") {
    return false;
  }
  if (entry.folderId !== undefined && entry.folderId !== null && typeof entry.folderId !== "string") {
    return false;
  }
  if (
    entry.importedAt !== undefined &&
    (typeof entry.importedAt !== "number" || !Number.isFinite(entry.importedAt))
  ) {
    return false;
  }
  if (entry.skipRanges !== undefined && !Array.isArray(entry.skipRanges)) {
    return false;
  }
  return true;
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

// one transaction: the changed episodes, the removed ones, the id list, and commit rev land together or not at all
async function writeSplit(
  name: string,
  index: SplitIndex,
  changed: StoredEpisode[],
  removedIds: string[]
): Promise<void> {
  const serialized = changed.map((ep) => [episodeKey(name, ep.id), JSON.stringify(ep)] as const);
  const tx = await openTransaction("readwrite");
  const rev = nextCommitRev();
  const store = tx.objectStore(STORE_NAME);
  for (const [key, value] of serialized) store.put(value, key);
  for (const id of removedIds) store.delete(episodeKey(name, id));
  store.put(JSON.stringify(index), name);
  store.put(rev, dbRevKey(name));
  await txDone(tx);
  knownDbRev.set(name, rev);
  safeRemoveLocalStorage(name);
}

type RecoveryReadResult =
  | { status: "ok"; episodes: StoredEpisode[]; fromSplit: boolean; rev: string | null }
  | { status: "error" };

type EpisodeReadResult<S extends { episodes: StoredEpisode[] }> =
  | { status: "ok"; value: StorageValue<S> | null; fromSplit: boolean }
  | { status: "provisional"; value: StorageValue<S>; baseRev: string | null }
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

function hasProvisionalDelta(
  current: StoredEpisode[],
  baseline: StoredEpisode[]
): boolean {
  if (current.length !== baseline.length) return true;
  for (let i = 0; i < current.length; i += 1) {
    if (current[i] !== baseline[i]) return true;
  }
  return false;
}

// merges genuine user deltas onto authoritative db episodes when a provisional fallback turns out to be stale
function mergeSupersededProvisional(
  dbEpisodes: StoredEpisode[],
  current: StoredEpisode[],
  provisional: Map<string, StoredEpisode>
): StoredEpisode[] {
  const currentById = new Map(current.map((ep) => [ep.id, ep]));
  const merged: StoredEpisode[] = [];
  const seen = new Set<string>();
  for (const dbEp of dbEpisodes) {
    if (seen.has(dbEp.id)) continue;
    seen.add(dbEp.id);
    const cur = currentById.get(dbEp.id);
    if (provisional.has(dbEp.id)) {
      if (!cur) continue;
      merged.push(cur === provisional.get(dbEp.id) ? dbEp : cur);
    } else {
      merged.push(cur ?? dbEp);
    }
  }
  for (const cur of current) {
    if (seen.has(cur.id)) continue;
    seen.add(cur.id);
    // untouched stale entry absent from newer db (e.g. confirmed clear) must never be resurrected
    if (provisional.has(cur.id) && cur === provisional.get(cur.id)) continue;
    merged.push(cur);
  }
  return merged;
}

// bounded read-only probe of indexeddb before writing after a failed or provisional hydration
async function recoverPersistedEpisodes(name: string): Promise<RecoveryReadResult> {
  const dbResult = await readDbRecord(name);
  if (dbResult.status === "error") return { status: "error" };
  if (dbResult.status === "missing") return { status: "ok", episodes: [], fromSplit: false, rev: dbResult.rev };

  let parsed: unknown;
  try {
    parsed = JSON.parse(dbResult.value);
  } catch (error) {
    console.warn("[episodePersistStorage] corrupt persisted payload during recovery.", error);
    return { status: "ok", episodes: [], fromSplit: false, rev: dbResult.rev };
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (parsed as Partial<SplitIndex>).layout === SPLIT_LAYOUT) {
    const index = parsed as SplitIndex;
    try {
      const episodes = await readEpisodes(name, Array.isArray(index.ids) ? index.ids : []);
      return { status: "ok", episodes, fromSplit: true, rev: dbResult.rev };
    } catch (error) {
      console.warn("[episodePersistStorage] split recovery read failed.", error);
      return { status: "error" };
    }
  }

  const legacy = parseLegacyPayload<{ episodes: StoredEpisode[] }>(parsed);
  if (!legacy) {
    console.warn("[episodePersistStorage] malformed persisted payload during recovery.");
    return { status: "ok", episodes: [], fromSplit: false, rev: dbResult.rev };
  }
  return { status: "ok", episodes: legacy.state.episodes, fromSplit: false, rev: dbResult.rev };
}

async function readPersisted<S extends { episodes: StoredEpisode[] }>(
  name: string
): Promise<EpisodeReadResult<S>> {
  let raw: string | null;
  let rawReadFailed = false;
  let hasProvisional = false;
  let provisionalBaseRev: string | null = null;
  try {
    const result = await readRawItem(name);
    raw = result.raw;
    rawReadFailed = result.readFailed;
    if ("provisionalBaseRev" in result) {
      hasProvisional = true;
      provisionalBaseRev = result.provisionalBaseRev ?? null;
    }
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
  if (hasProvisional) {
    return { status: "provisional", value: legacy, baseRev: provisionalBaseRev };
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
  // tracks a marked localstorage fallback hydrated while indexeddb was unreadable so writes verify live db rev first
  let provisionalFallback = false;
  let provisionalBaseRev: string | null = null;
  let provisionalEntries = new Map<string, StoredEpisode>();
  let provisionalList: StoredEpisode[] = [];
  let supersededProvisional = false;
  let supersededPrior: StoredEpisode[] = [];
  // incremented on removeItem so an in-flight write can never resurrect cleared episodes
  let generation = 0;

  const resetProvisionalState = () => {
    provisionalFallback = false;
    provisionalBaseRev = null;
    provisionalEntries = new Map();
    provisionalList = [];
    supersededProvisional = false;
    supersededPrior = [];
  };

  const write = async (name: string, value: StorageValue<S>, gen: number): Promise<boolean> => {
    if (gen !== generation) return false;
    if (provisionalFallback) {
      const probed = await recoverPersistedEpisodes(name);
      if (gen !== generation) return false;
      if (probed.status === "error") {
        // indexeddb is still unreadable: preserve genuine local edits under the original baseRev without touching db
        knownDbRev.set(name, provisionalBaseRev);
        try {
          localStorage.setItem(name, markLocalFallbackValue(JSON.stringify(value), provisionalBaseRev));
          return gen === generation;
        } catch (fallbackErr) {
          console.warn("[episodePersistStorage] fallback persistence write failed.", fallbackErr);
          return false;
        }
      }
      if (probed.rev === provisionalBaseRev) {
        // db revision matches baseRev: fallback was genuinely newer than db, proceed with normal write
        resetProvisionalState();
        written = probed.fromSplit
          ? new Map(probed.episodes.map((ep) => [ep.id, ep]))
          : new Map();
      } else {
        // db revision advanced past baseRev: stale fallback was superseded by a newer db save or clear
        provisionalFallback = false;
        provisionalBaseRev = null;
        supersededProvisional = true;
        supersededPrior = probed.episodes;
        written = probed.fromSplit
          ? new Map(probed.episodes.map((ep) => [ep.id, ep]))
          : new Map();
        if (!hasProvisionalDelta(value.state.episodes, provisionalList)) {
          safeRemoveLocalStorage(name);
          return gen === generation;
        }
      }
    }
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
    const episodes = supersededProvisional
      ? mergeSupersededProvisional(supersededPrior, value.state.episodes, provisionalEntries)
      : unseenPrior.length > 0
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
        resetProvisionalState();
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
      if (lastList !== undefined && !needsRecovery && !provisionalFallback) {
        return null;
      }

      if (result.status === "provisional") {
        needsRecovery = false;
        recoveryComplete = false;
        unseenPrior = [];
        fallbackEntries = new Map();
        failedRecoveryList = undefined;
        provisionalFallback = true;
        provisionalBaseRev = result.baseRev;
        provisionalEntries = new Map(result.value.state.episodes.map((ep) => [ep.id, ep]));
        provisionalList = result.value.state.episodes;
        supersededProvisional = false;
        supersededPrior = [];
        lastList = result.value.state.episodes;
        written = new Map();
        return result.value;
      }

      resetProvisionalState();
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
      if (needsRecovery && lastList === undefined && value.state.episodes.length === 0 && !pending && !writing) return;
      if (needsRecovery && !recoveryComplete && value.state.episodes === failedRecoveryList && !pending && !writing) return;
      if (value.state.episodes === lastList && !pending && !writing) return;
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
      resetProvisionalState();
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
