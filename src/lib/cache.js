/**
 * Persistent IndexedDB cache for Oura collections (excluding personal_info).
 * Replaces sql.js + localStorage to avoid the ~5 MB localStorage quota and
 * eliminate the 688 KB WASM bundle / 'wasm-unsafe-eval' CSP exception.
 */

const DB_NAME = 'oura-analytics-cache';
const DB_VERSION = 1;
const ITEMS_STORE = 'items';
const META_STORE = 'meta';
const LEGACY_SQLITE_KEY = 'oura-analytics-sqlite';

let dbPromise;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      try {
        // Free up legacy localStorage quota from older sql.js versions.
        localStorage.removeItem(LEGACY_SQLITE_KEY);
      } catch {
        /* private mode / blocked storage */
      }

      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }

      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(ITEMS_STORE)) {
          const items = db.createObjectStore(ITEMS_STORE, { keyPath: ['collection', 'id'] });
          items.createIndex('by_collection', 'collection', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = undefined;
        reject(request.error);
      };
    });
  }
  return dbPromise;
}

function waitTx(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function waitReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function itemDay(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.day) return item.day;
  const stamp = item.timestamp || item.bedtime_start || item.start_datetime || item.start_time || '';
  return stamp ? String(stamp).slice(0, 10) : null;
}

export function itemId(item, fallback = 'item') {
  if (item?.id != null) return String(item.id);
  if (item?.timestamp_unix != null) return `ts:${item.timestamp_unix}`;
  const stamp = item?.timestamp || item?.start_datetime || item?.start_time || '';
  if (stamp) return `ts:${stamp}`;
  const day = itemDay(item);
  return day ? `${day}:${fallback}` : fallback;
}

export async function upsertCollectionItems(collection, items) {
  if (!Array.isArray(items) || !items.length || collection === 'personal_info') return;
  try {
    const db = await openDb();
    const tx = db.transaction(ITEMS_STORE, 'readwrite');
    const store = tx.objectStore(ITEMS_STORE);
    for (const [index, item] of items.entries()) {
      store.put({
        collection,
        id: itemId(item, String(index)),
        day: itemDay(item),
        payload: item,
      });
    }
    await waitTx(tx);
  } catch {
    /* quota / private mode — best-effort */
  }
}

export async function getCollectionItems(collection, { startDay = null, endDay = null } = {}) {
  try {
    const db = await openDb();
    const tx = db.transaction(ITEMS_STORE, 'readonly');
    const index = tx.objectStore(ITEMS_STORE).index('by_collection');
    const records = await waitReq(index.getAll(collection));
    const filtered = [];
    for (const rec of records || []) {
      const day = rec.day;
      if (startDay && endDay && day && (day < startDay || day > endDay)) continue;
      if (startDay && !endDay && day && day < startDay) continue;
      if (!startDay && endDay && day && day > endDay) continue;
      filtered.push(rec);
    }
    filtered.sort((a, b) => (a.day || '').localeCompare(b.day || ''));
    return filtered.map((rec) => rec.payload);
  } catch {
    return [];
  }
}

export async function getMeta(key) {
  try {
    const db = await openDb();
    const tx = db.transaction(META_STORE, 'readonly');
    const record = await waitReq(tx.objectStore(META_STORE).get(key));
    return record?.value ?? null;
  } catch {
    return null;
  }
}

export async function setMeta(key, value) {
  try {
    const db = await openDb();
    const tx = db.transaction(META_STORE, 'readwrite');
    tx.objectStore(META_STORE).put({ key, value: String(value) });
    await waitTx(tx);
  } catch {
    /* best-effort */
  }
}

export async function clearCache() {
  try {
    localStorage.removeItem(LEGACY_SQLITE_KEY);
  } catch {
    /* private mode / blocked storage */
  }
  try {
    const db = await openDb();
    const tx = db.transaction([ITEMS_STORE, META_STORE], 'readwrite');
    tx.objectStore(ITEMS_STORE).clear();
    tx.objectStore(META_STORE).clear();
    await waitTx(tx);
  } catch {
    /* best-effort */
  }
}

export function cacheAge(fetchedAt) {
  const minutes = Math.max(1, Math.round((Date.now() - fetchedAt) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
