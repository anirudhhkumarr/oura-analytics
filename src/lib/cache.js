/**
 * In-memory cache only: health data is never persisted to localStorage or
 * sessionStorage, and is cleared immediately on disconnect or session expiry.
 */

const collections = new Map();
const meta = new Map();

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
  if (!Array.isArray(items) || !items.length) return;
  let bucket = collections.get(collection);
  if (!bucket) {
    bucket = new Map();
    collections.set(collection, bucket);
  }
  for (const [index, item] of items.entries()) {
    bucket.set(itemId(item, String(index)), {
      day: itemDay(item),
      item,
    });
  }
}

export async function getCollectionItems(collection, { startDay = null, endDay = null } = {}) {
  const bucket = collections.get(collection);
  if (!bucket) return [];
  const rows = [];
  for (const { day, item } of bucket.values()) {
    if (startDay && endDay && day && (day < startDay || day > endDay)) continue;
    if (startDay && !endDay && day && day < startDay) continue;
    if (!startDay && endDay && day && day > endDay) continue;
    rows.push({ day: day || '', item });
  }
  rows.sort((a, b) => a.day.localeCompare(b.day));
  return rows.map((row) => row.item);
}

export async function getMeta(key) {
  return meta.has(key) ? meta.get(key) : null;
}

export async function setMeta(key, value) {
  meta.set(key, String(value));
}

export function clearCache() {
  collections.clear();
  meta.clear();
}

export function cacheAge(fetchedAt) {
  const minutes = Math.max(1, Math.round((Date.now() - fetchedAt) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
