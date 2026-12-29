import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  checkSession,
  consumeAuthRedirect,
  logout,
  purgeLegacyStorage,
  startOuraLogin,
} from '../lib/auth.js';
import { cacheAge, clearCache } from '../lib/cache.js';
import { fetchDashboard, hasRemoteSyncUpdate, loadCachedDashboard } from '../lib/oura.js';
import { aggregateRows, availableMetricsFor, buildDailySeries } from '../lib/series.js';

const UI_KEY = 'oura-analytics-ui';
const VALID_DAYS = new Set(['7', '30', '90']);
const VALID_GRANULARITIES = new Set(['daily', 'weekly', 'monthly']);
const VALID_LAGS = new Set([0, 1, 2, 3, 7]);

function sanitizeUi(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean = {};
  if (VALID_DAYS.has(String(raw.days))) clean.days = String(raw.days);
  if (VALID_GRANULARITIES.has(raw.granularity)) clean.granularity = raw.granularity;
  if (VALID_LAGS.has(Number(raw.lag))) clean.lag = Number(raw.lag);
  for (const listKey of ['tsMetrics', 'corrMetrics', 'clusterMetrics']) {
    if (Array.isArray(raw[listKey])) {
      clean[listKey] = raw[listKey].filter((v) => typeof v === 'string');
    }
  }
  for (const key of ['regX', 'regY']) {
    if (typeof raw[key] === 'string') clean[key] = raw[key];
  }
  const k = Number(raw.clusterK);
  if (Number.isInteger(k) && k >= 2 && k <= 6) clean.clusterK = k;
  return clean;
}

function loadUi() {
  try {
    return sanitizeUi(JSON.parse(localStorage.getItem(UI_KEY) || '{}'));
  } catch {
    return {};
  }
}

function writeUi(next) {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(sanitizeUi(next)));
  } catch {
    /* private mode / blocked storage */
  }
}

export function useDashboard() {
  const initial = useMemo(() => loadUi(), []);
  const [days, setDaysState] = useState(initial.days || '30');
  const [granularity, setGranularityState] = useState(initial.granularity || 'daily');
  const [lag, setLagState] = useState(Number(initial.lag ?? 0));
  const [ui, setUi] = useState(initial);
  const [dashboard, setDashboard] = useState(null);
  const [notice, setNotice] = useState({ message: '', error: false });
  const [loading, setLoading] = useState(false);
  const [connected, setConnected] = useState(false);
  const didInitRef = useRef(false);
  const authNoticeRef = useRef(null);

  const persistUi = useCallback((patch) => {
    setUi((prev) => {
      const next = { ...prev, ...patch };
      writeUi(next);
      return next;
    });
  }, []);

  const setDays = useCallback((value) => {
    setDaysState(value);
    persistUi({ days: value });
  }, [persistUi]);

  const setGranularity = useCallback((value) => {
    setGranularityState(value);
    persistUi({ granularity: value });
  }, [persistUi]);

  const setLag = useCallback((value) => {
    setLagState(value);
    persistUi({ lag: value });
  }, [persistUi]);

  const daily = useMemo(() => {
    if (!dashboard?.raw) return { rows: [], metrics: [] };
    return buildDailySeries(dashboard.raw);
  }, [dashboard]);

  const rows = useMemo(
    () => aggregateRows(daily.rows, granularity),
    [daily.rows, granularity],
  );

  const metrics = useMemo(() => availableMetricsFor(rows), [rows]);

  const load = useCallback(async ({ force = false } = {}) => {
    setLoading(true);
    const cached = await loadCachedDashboard(Number(days));
    if (cached && !force) {
      setDashboard(cached);
      const when = cached.cache?.lastFetchAt
        ? ` (${cacheAge(cached.cache.lastFetchAt)})`
        : '';
      setNotice({ message: `Showing cached session data${when}. Checking for updates…`, error: false });
    }
    try {
      const authenticated = await checkSession();
      if (!authenticated) {
        clearCache();
        setDashboard(null);
        setConnected(false);
        const authNotice = authNoticeRef.current;
        authNoticeRef.current = null;
        setNotice(authNotice || {
          message: 'Connect your Oura account to get started.',
          error: false,
        });
        return;
      }
      authNoticeRef.current = null;
      setConnected(true);
      const data = await fetchDashboard(Number(days), {
        force,
        onProgress: (message) => setNotice({ message, error: false }),
      });
      setDashboard(data);
      setNotice({
        message: data.cache?.reusedHistory
          ? 'Updated recent days. Older history served from memory.'
          : '',
        error: false,
      });
    } catch (error) {
      if (error.status === 401) {
        clearCache();
        setDashboard(null);
        setConnected(false);
        setNotice({ message: error.message, error: true });
      } else if (cached) {
        setDashboard(cached);
        setNotice({
          message: `Showing cached session data. ${error.message}`,
          error: true,
        });
      } else {
        setNotice({ message: error.message, error: true });
      }
    } finally {
      didInitRef.current = true;
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    if (!didInitRef.current) {
      purgeLegacyStorage();
      const authNotice = consumeAuthRedirect();
      if (authNotice) authNoticeRef.current = authNotice;
    }
    const handle = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(handle);
  }, [load]);

  useEffect(() => {
    if (!connected) return undefined;
    const poll = window.setInterval(() => {
      void (async () => {
        const lastFetchAt = dashboard?.cache?.lastFetchAt;
        if (await hasRemoteSyncUpdate(lastFetchAt)) {
          await load({ force: false });
        }
      })();
    }, 60_000);
    return () => window.clearInterval(poll);
  }, [connected, dashboard?.cache?.lastFetchAt, load]);

  const connect = useCallback(() => {
    startOuraLogin();
  }, []);

  const disconnect = useCallback(async () => {
    await logout();
    clearCache();
    setConnected(false);
    setDashboard(null);
    setNotice({ message: 'Disconnected and cleared session data.', error: false });
  }, []);

  return {
    days,
    setDays,
    granularity,
    setGranularity,
    lag,
    setLag,
    ui,
    persistUi,
    dashboard,
    rows,
    metrics,
    notice,
    loading,
    load,
    connect,
    disconnect,
    connected,
  };
}
