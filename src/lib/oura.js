import { authHeaders, getApiBase } from './auth.js';
import {
  getCollectionItems,
  getMeta,
  setMeta,
  upsertCollectionItems,
} from './cache.js';

/** Days that Oura may still revise (tonight's sleep / today's activity). */
const MUTABLE_DAYS = 2;

/** Earliest date requested when viewing "All time" history. */
const ALL_TIME_START = '2015-01-01';

/** Cap high-frequency heartrate window so "All time" stays fast and under rate limits. */
const MAX_HEARTRATE_DAYS = 90;

/** Dense beat-level series — only refresh the mutable window. */
const DENSE_TIMESERIES = new Set(['interbeat_interval']);

/**
 * Oura usercollection routes rendered by analytics (`personal_info` excluded).
 * date: start_date/end_date · datetime: start_datetime/end_datetime · none: no range filter
 */
const COLLECTIONS = [
  { name: 'daily_sleep', path: '/usercollection/daily_sleep', range: 'date' },
  { name: 'daily_readiness', path: '/usercollection/daily_readiness', range: 'date' },
  { name: 'daily_activity', path: '/usercollection/daily_activity', range: 'date' },
  { name: 'daily_stress', path: '/usercollection/daily_stress', range: 'date' },
  { name: 'daily_resilience', path: '/usercollection/daily_resilience', range: 'date' },
  { name: 'daily_spo2', path: '/usercollection/daily_spo2', range: 'date' },
  { name: 'daily_cardiovascular_age', path: '/usercollection/daily_cardiovascular_age', range: 'date' },
  { name: 'vo2_max', path: '/usercollection/vO2_max', range: 'date' },
  { name: 'sleep_time', path: '/usercollection/sleep_time', range: 'date' },
  { name: 'sleep', path: '/usercollection/sleep', range: 'date' },
  { name: 'workout', path: '/usercollection/workout', range: 'date' },
  { name: 'session', path: '/usercollection/session', range: 'date' },
  { name: 'rest_mode_period', path: '/usercollection/rest_mode_period', range: 'date' },
  { name: 'tag', path: '/usercollection/tag', range: 'date' },
  { name: 'enhanced_tag', path: '/usercollection/enhanced_tag', range: 'date' },
  { name: 'blood_glucose', path: '/usercollection/blood_glucose', range: 'date' },
  { name: 'activation_status', path: '/usercollection/activation_status', range: 'date' },
  { name: 'heartrate', path: '/usercollection/heartrate', range: 'datetime' },
  { name: 'ring_battery_level', path: '/usercollection/ring_battery_level', range: 'datetime' },
  { name: 'interbeat_interval', path: '/usercollection/interbeat_interval', range: 'datetime' },
  { name: 'ring_configuration', path: '/usercollection/ring_configuration', range: 'none' },
];

const CACHE_COLLECTIONS = COLLECTIONS.map((c) => c.name);

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(response, attempt) {
  const retryAfter = Number(response.headers.get('Retry-After'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 10_000);
  }
  return Math.min(750 * (2 ** attempt), 6_000);
}

async function oura(path, query = {}) {
  const apiRoot = getApiBase();
  const data = [];
  let nextToken;
  do {
    const url = new URL(`${apiRoot}/api/v2${path}`, location.origin);
    Object.entries({ ...query, ...(nextToken ? { next_token: nextToken } : {}) })
      .forEach(([key, value]) => url.searchParams.set(key, value));
    let response;
    for (let attempt = 0; attempt <= 2; attempt += 1) {
      try {
        response = await fetch(url, {
          method: 'GET',
          headers: { Accept: 'application/json', ...authHeaders() },
        });
      } catch {
        throw new Error('Could not reach the Oura proxy. Please try again shortly.');
      }
      if (response.status !== 429 || attempt === 2) break;
      await sleep(retryDelayMs(response, attempt));
    }
    if (response.status === 401) {
      const error = new Error('Your session expired. Please connect your Oura account again.');
      error.status = 401;
      throw error;
    }
    if (!response.ok) {
      throw new Error(`Oura API request failed (${response.status}) for ${path}.`);
    }
    const page = await response.json();
    if (Array.isArray(page.data)) data.push(...page.data);
    else return page;
    nextToken = page.next_token;
  } while (nextToken);
  return { data };
}

function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(day, delta) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return isoDay(date);
}

function rangeQuery(range, startDay, endDay) {
  if (range === 'none') return {};
  if (range === 'datetime') {
    return {
      start_datetime: new Date(`${startDay}T00:00:00.000Z`).toISOString(),
      end_datetime: endDay === isoDay(new Date())
        ? new Date().toISOString()
        : new Date(`${endDay}T23:59:59.999Z`).toISOString(),
    };
  }
  return { start_date: startDay, end_date: endDay };
}

function chunkDateRange(startDay, endDay, chunkDays = 7) {
  const chunks = [];
  let cursor = startDay;
  while (cursor <= endDay) {
    const chunkEnd = addDays(cursor, chunkDays - 1);
    chunks.push([cursor, chunkEnd < endDay ? chunkEnd : endDay]);
    cursor = addDays(cursor, chunkDays);
  }
  return chunks;
}

function buildDashboard(raw) {
  const byDay = new Map();
  for (const [key, collection] of [
    ['sleep_score', raw.daily_sleep?.data],
    ['readiness_score', raw.daily_readiness?.data],
    ['activity_score', raw.daily_activity?.data],
  ]) {
    for (const item of collection || []) {
      byDay.set(item.day, { ...(byDay.get(item.day) || { day: item.day }), [key]: item.score });
    }
  }
  const daily = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  const latest = (rows) => rows?.[rows.length - 1] || {};
  const sleepRows = raw.sleep?.data || [];
  const latestLongSleep = [...sleepRows].reverse().find((s) => s?.type === 'long_sleep')
    || [...sleepRows].reverse().find((s) => Number.isFinite(s?.total_sleep_duration))
    || {};
  const latestActivity = latest(raw.daily_activity?.data);
  const latestSpo2 = latest(raw.daily_spo2?.data);
  const round1 = (val) => (Number.isFinite(val) ? Math.round(val * 10) / 10 : null);

  return {
    daily,
    raw,
    errors: raw.__errors || {},
    collection_counts: Object.fromEntries(
      Object.entries(raw)
        .filter(([name]) => name !== '__errors')
        .map(([name, value]) => [
          name,
          Array.isArray(value?.data) ? value.data.length : value ? 1 : 0,
        ]),
    ),
    summary: {
      hrv: Number.isFinite(latestLongSleep.average_hrv) ? Math.round(latestLongSleep.average_hrv) : null,
      rhr: Number.isFinite(latestLongSleep.lowest_heart_rate) ? Math.round(latestLongSleep.lowest_heart_rate) : null,
      totalSleepHours: Number.isFinite(latestLongSleep.total_sleep_duration)
        ? round1(latestLongSleep.total_sleep_duration / 3600)
        : null,
      efficiency: Number.isFinite(latestLongSleep.efficiency) ? Math.round(latestLongSleep.efficiency) : null,
      steps: Number.isFinite(latestActivity.steps) ? latestActivity.steps : null,
      spo2: round1(latestSpo2.spo2_percentage?.average),
    },
  };
}

async function needsHistoricalBackfill(startDay, immutableEnd) {
  if (immutableEnd < startDay) return false;
  const historyStart = await getMeta('history_start');
  if (historyStart && historyStart <= startDay) return false;
  return true;
}

async function loadRawFromCache(startDay, endDay) {
  const raw = {};
  for (const name of CACHE_COLLECTIONS) {
    raw[name] = { data: await getCollectionItems(name, { startDay, endDay }) };
  }
  return raw;
}

function resolveStartDay(days, endDay) {
  if (days === 'all') return ALL_TIME_START;
  return addDays(endDay, -(Math.max(1, Number(days) || 30) - 1));
}

/**
 * Fetch dashboard data through the Worker session proxy, reusing immutable
 * older days from the in-memory cache and refreshing the mutable window.
 */
export async function fetchDashboard(days, { force = false, onProgress } = {}) {
  const endDay = isoDay(new Date());
  const startDay = resolveStartDay(days, endDay);
  const mutableStart = addDays(endDay, -(MUTABLE_DAYS - 1));
  const immutableEnd = addDays(mutableStart, -1);

  const covered = !force && !(await needsHistoricalBackfill(startDay, immutableEnd));
  const fetchStart = force || !covered ? startDay : mutableStart;

  if (onProgress) {
    onProgress(covered
      ? 'Updating recent days…'
      : 'Loading history into local cache…');
  }

  const errors = {};
  let fetchedAny = false;
  let authError = null;
  const CHUNKED_COLLECTIONS = new Set(['heartrate']);
  const FETCH_CONCURRENCY = 4;
  const chunkedTasks = [];
  const otherTasks = [];
  const heartrateFloor = addDays(endDay, -(MAX_HEARTRATE_DAYS - 1));

  for (const { name, path, range } of COLLECTIONS) {
    const windowStart = DENSE_TIMESERIES.has(name) ? mutableStart : fetchStart;
    if (CHUNKED_COLLECTIONS.has(name) && range === 'datetime') {
      const hrStart = windowStart < heartrateFloor ? heartrateFloor : windowStart;
      for (const [cStart, cEnd] of chunkDateRange(hrStart, endDay, 30)) {
        chunkedTasks.push({ name, path, query: rangeQuery(range, cStart, cEnd) });
      }
    } else {
      otherTasks.push({ name, path, query: rangeQuery(range, windowStart, endDay) });
    }
  }
  const tasks = [...chunkedTasks, ...otherTasks];

  let nextIndex = 0;

  async function worker() {
    while (nextIndex < tasks.length && !authError) {
      const { name, path, query } = tasks[nextIndex];
      nextIndex += 1;
      try {
        const page = await oura(path, query);
        await upsertCollectionItems(name, page.data || []);
        fetchedAny = true;
      } catch (error) {
        if (error.status === 401) {
          authError = error;
          return;
        }
        errors[name] = error.message;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, tasks.length) }, () => worker()));
  if (authError) throw authError;

  if (!fetchedAny && Object.keys(errors).length) {
    throw new Error(Object.values(errors)[0] || 'All Oura API requests failed.');
  }

  await setMeta('last_fetch_at', String(Date.now()));
  await setMeta('last_fetch_end', endDay);
  if (force || !covered || fetchStart === startDay) {
    const previous = await getMeta('history_start');
    if (!previous || startDay < previous || force) await setMeta('history_start', startDay);
  }

  const raw = await loadRawFromCache(startDay, endDay);
  const allSleep = await getCollectionItems('sleep');
  raw.__errors = errors;
  const dashboard = buildDashboard(raw);
  dashboard.all_sleep = allSleep;
  dashboard.cache = {
    fetchStart,
    startDay,
    endDay,
    reusedHistory: covered && !force,
    lastFetchAt: Number(await getMeta('last_fetch_at')) || Date.now(),
  };
  return dashboard;
}

/** True when the worker has a webhook event newer than our last fetch. */
export async function hasRemoteSyncUpdate(lastFetchAt) {
  try {
    const response = await fetch(`${getApiBase()}/sync-status`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...authHeaders() },
    });
    if (!response.ok) return false;
    const body = await response.json();
    const remote = Number(body.last_event_at || 0);
    return Boolean(remote && remote > (Number(lastFetchAt) || 0));
  } catch {
    return false;
  }
}

/** Build a dashboard view from the in-memory cache only (no network). */
export async function loadCachedDashboard(days) {
  const endDay = isoDay(new Date());
  const startDay = resolveStartDay(days, endDay);
  const raw = await loadRawFromCache(startDay, endDay);
  const allSleep = await getCollectionItems('sleep');
  const hasData = Object.values(raw).some((value) => (
    Array.isArray(value?.data) ? value.data.length > 0 : Boolean(value)
  ));
  if (!hasData) return null;
  const dashboard = buildDashboard(raw);
  dashboard.all_sleep = allSleep;
  dashboard.cache = {
    fetchStart: null,
    startDay,
    endDay,
    reusedHistory: true,
    lastFetchAt: Number(await getMeta('last_fetch_at')) || null,
  };
  return dashboard;
}
