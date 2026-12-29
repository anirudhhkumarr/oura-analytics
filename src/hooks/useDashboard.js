import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  checkSession,
  clearSession,
  consumeAuthRedirect,
  logout,
  purgeLegacyStorage,
  startOuraLogin,
} from '../lib/auth.js';
import { cacheAge, clearCache } from '../lib/cache.js';
import { fetchDashboard, hasRemoteSyncUpdate, loadCachedDashboard } from '../lib/oura.js';
import { aggregateRows, availableMetricsFor, buildDailySeries } from '../lib/series.js';
import {
  DEFAULT_TRIGGER_SETTINGS,
  evaluateRecoveryAlerts,
  isIsoDay,
  localIsoDay,
  sanitizeTriggerSettings,
} from '../lib/triggers.js';

const UI_KEY = 'oura-analytics-ui';
const VALID_DAYS = new Set(['7', '30', '90', '365', 'all']);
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
  if (raw.triggerWindowDays != null || raw.triggerZThreshold != null) {
    const trig = sanitizeTriggerSettings({
      windowDays: raw.triggerWindowDays,
      zThreshold: raw.triggerZThreshold,
    });
    if (raw.triggerWindowDays != null) clean.triggerWindowDays = trig.windowDays;
    if (raw.triggerZThreshold != null) clean.triggerZThreshold = trig.zThreshold;
  }
  if (isIsoDay(raw.triggerDismissedDay)) clean.triggerDismissedDay = raw.triggerDismissedDay;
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

  const triggerSettings = useMemo(() => sanitizeTriggerSettings({
    windowDays: ui.triggerWindowDays ?? DEFAULT_TRIGGER_SETTINGS.windowDays,
    zThreshold: ui.triggerZThreshold ?? DEFAULT_TRIGGER_SETTINGS.zThreshold,
  }), [ui.triggerWindowDays, ui.triggerZThreshold]);

  const updateTriggerSettings = useCallback((patch) => {
    const next = sanitizeTriggerSettings({ ...triggerSettings, ...patch });
    persistUi({
      triggerWindowDays: next.windowDays,
      triggerZThreshold: next.zThreshold,
    });
  }, [persistUi, triggerSettings]);

  const dismissAlertToday = useCallback(() => {
    persistUi({ triggerDismissedDay: localIsoDay() });
  }, [persistUi]);

  const restoreAlert = useCallback(() => {
    persistUi({ triggerDismissedDay: null });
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

  const recoveryAlert = useMemo(() => {
    const allSleep = dashboard?.all_sleep || dashboard?.raw?.sleep?.data;
    if (!Array.isArray(allSleep) || !allSleep.length) return null;
    return evaluateRecoveryAlerts(allSleep, {
      ...triggerSettings,
      today: localIsoDay(),
      dismissedDay: ui.triggerDismissedDay || null,
    });
  }, [dashboard, triggerSettings, ui.triggerDismissedDay]);

  const load = useCallback(async ({ force = false } = {}) => {
    setLoading(true);
    let authNotice = null;
    if (!didInitRef.current) {
      didInitRef.current = true;
      purgeLegacyStorage();
      authNotice = await consumeAuthRedirect();
      if (authNotice) setNotice(authNotice);
    }

    const cached = await loadCachedDashboard(days);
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
        setConnected(false);
        setNotice(authNotice?.error ? authNotice : {
          message: cached
            ? 'Showing cached history. Connect Oura to refresh.'
            : 'Connect your Oura account to get started.',
          error: false,
        });
        return;
      }
      setConnected(true);
      const data = await fetchDashboard(days, {
        force,
        onProgress: (message) => setNotice({ message, error: false }),
      });
      setDashboard(data);
      setNotice({
        message: data.cache?.reusedHistory
          ? 'Updated recent days. Older history served from local cache.'
          : '',
        error: false,
      });
    } catch (error) {
      if (error.status === 401) {
        clearSession();
        setConnected(false);
        setNotice({
          message: cached
            ? `Showing cached history. ${error.message}`
            : error.message,
          error: true,
        });
      } else if (cached) {
        setDashboard(cached);
        setNotice({
          message: `Showing cached history. ${error.message}`,
          error: true,
        });
      } else {
        setNotice({ message: error.message, error: true });
      }
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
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
    await clearCache();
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
    recoveryAlert,
    updateTriggerSettings,
    dismissAlertToday,
    restoreAlert,
  };
}
