/**
 * Pure Recovery Crash & Snowball Alert detection helper.
 *
 * Watches Overnight HRV (`average_hrv`) and Resting Heart Rate (`lowest_heart_rate`)
 * against strictly causal rolling home-only baselines (median + scaled MAD) derived
 * solely from each user's prior history — no hardcoded personal thresholds.
 */

const MAD_SCALE = 1.4826;
const RELATIVE_SIGMA_FLOOR = 0.02;
const MIN_SIGMA_FLOOR = 0.5;
const DEFAULT_TRAVEL_OFFSET_MINUTES = 120;
const CYCLE_CANDIDATE_LAGS = [7, 14, 21, 28];
const MIN_CYCLE_HOME_NIGHTS = 28;
const MIN_CYCLE_PAIRS = 21;
const MIN_CYCLE_CORRELATION = 0.3;
const CYCLE_ALPHA = 0.05;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const OFFSET_RE = /([+-])(\d{2}):?(\d{2})$/;

export const DEFAULT_TRIGGER_SETTINGS = Object.freeze({
  windowDays: 28,
  zThreshold: 1.5,
  minBaselineN: 7,
});

export function sanitizeTriggerSettings(raw = {}) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawWindow = Number(input.windowDays);
  const windowDays = Number.isFinite(rawWindow)
    ? Math.min(180, Math.max(7, Math.round(rawWindow)))
    : DEFAULT_TRIGGER_SETTINGS.windowDays;

  const rawZ = Number(input.zThreshold);
  const zThreshold = Number.isFinite(rawZ)
    ? Math.min(4.0, Math.max(0.5, Math.round(rawZ * 100) / 100))
    : DEFAULT_TRIGGER_SETTINGS.zThreshold;

  const rawMinN = Number(input.minBaselineN);
  const maxMinN = Math.min(30, windowDays);
  const minBaselineN = Number.isFinite(rawMinN)
    ? Math.min(maxMinN, Math.max(3, Math.round(rawMinN)))
    : Math.min(maxMinN, DEFAULT_TRIGGER_SETTINGS.minBaselineN);

  return { windowDays, zThreshold, minBaselineN };
}

export function isIsoDay(value) {
  return typeof value === 'string' && DAY_RE.test(value);
}

export function isDayDismissed(dismissedDay, today) {
  return isIsoDay(dismissedDay) && isIsoDay(today) && dismissedDay === today;
}

export function localIsoDay(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseUtcOffsetMinutes(isoTimestamp) {
  if (typeof isoTimestamp !== 'string') return null;
  const trimmed = isoTimestamp.trim();
  if (!trimmed) return null;
  if (/Z$/i.test(trimmed)) return 0;
  const match = trimmed.match(OFFSET_RE);
  if (!match) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 14 || minutes >= 60) {
    return null;
  }
  const total = sign * (hours * 60 + minutes);
  return Math.abs(total) <= 14 * 60 ? total : null;
}

export function formatUtcOffset(offsetMinutes) {
  if (!Number.isFinite(offsetMinutes)) return null;
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(Math.round(offsetMinutes));
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

function diffCalendarDays(earlierDay, laterDay) {
  const [y1, m1, d1] = earlierDay.split('-').map(Number);
  const [y2, m2, d2] = laterDay.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

function sleepDayKey(item) {
  if (isIsoDay(item.day)) return item.day;
  if (typeof item.bedtime_start === 'string' && item.bedtime_start.length >= 10) {
    const candidate = item.bedtime_start.slice(0, 10);
    if (isIsoDay(candidate)) return candidate;
  }
  return null;
}

function sleepDurationValue(item) {
  if (Number.isFinite(item.total_sleep_duration)) return item.total_sleep_duration;
  if (Number.isFinite(item.time_in_bed)) return item.time_in_bed;
  return 0;
}

/**
 * Join each day with its longest `long_sleep` record only.
 * Naps, `sleep`, `rest`, and other fragments are strictly ignored.
 */
export function selectLongestLongSleepByDay(sleepRecords) {
  if (!Array.isArray(sleepRecords)) return [];
  const byDay = new Map();
  for (const item of sleepRecords) {
    if (!item || typeof item !== 'object') continue;
    if (item.type !== 'long_sleep') continue;
    const day = sleepDayKey(item);
    if (!day) continue;
    const prev = byDay.get(day);
    if (!prev || sleepDurationValue(item) > sleepDurationValue(prev)) {
      byDay.set(day, item);
    }
  }
  return [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, item]) => ({
      day,
      bedtime_start: typeof item.bedtime_start === 'string' ? item.bedtime_start : null,
      utcOffsetMinutes: parseUtcOffsetMinutes(item.bedtime_start),
      total_sleep_duration: sleepDurationValue(item),
      average_hrv: Number.isFinite(item.average_hrv) ? item.average_hrv : null,
      lowest_heart_rate: Number.isFinite(item.lowest_heart_rate) ? item.lowest_heart_rate : null,
    }));
}

/**
 * Find the modal home UTC offset across history.
 * Ties break in favor of the most recently observed tied offset.
 */
export function detectHomeUtcOffset(nights) {
  if (!Array.isArray(nights) || !nights.length) return null;
  const stats = new Map();
  for (const night of nights) {
    const offset = night?.utcOffsetMinutes;
    if (!Number.isFinite(offset)) continue;
    const existing = stats.get(offset);
    if (!existing) {
      stats.set(offset, { count: 1, lastDay: night.day || '' });
    } else {
      existing.count += 1;
      if ((night.day || '') >= existing.lastDay) existing.lastDay = night.day || '';
    }
  }
  let bestOffset = null;
  let bestCount = 0;
  let bestLastDay = '';
  for (const [offset, info] of stats.entries()) {
    if (info.count > bestCount || (info.count === bestCount && info.lastDay > bestLastDay)) {
      bestOffset = offset;
      bestCount = info.count;
      bestLastDay = info.lastDay;
    }
  }
  return bestOffset;
}

/**
 * Flag a night as travel only when its UTC offset differs by >= 2 hours (120 min)
 * from the modal home offset, keeping 1-hour DST shifts classified as home.
 */
export function isTravelOffset(
  utcOffsetMinutes,
  homeOffsetMinutes,
  thresholdMinutes = DEFAULT_TRAVEL_OFFSET_MINUTES,
) {
  if (!Number.isFinite(utcOffsetMinutes) || !Number.isFinite(homeOffsetMinutes)) return false;
  return Math.abs(utcOffsetMinutes - homeOffsetMinutes) >= thresholdMinutes;
}

export function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Compute robust baseline location (median) and scale (1.4826 * MAD) with a
 * scale-free safety floor so flat windows cannot produce division by zero or
 * fire alerts on negligible rounding jitter.
 */
export function madStats(values) {
  if (!Array.isArray(values) || !values.length) return null;
  const med = median(values);
  const absDevs = values.map((v) => Math.abs(v - med));
  const mad = median(absDevs);
  const rawSigma = MAD_SCALE * mad;
  const floor = Math.max(Math.abs(med) * RELATIVE_SIGMA_FLOOR, MIN_SIGMA_FLOOR);
  const sigma = Math.max(rawSigma, floor);
  return {
    median: med,
    mad,
    rawSigma,
    sigma,
    floorApplied: rawSigma < floor,
    n: values.length,
  };
}

/** Complementary error function approximation (Abramowitz & Stegun 7.1.26). */
function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(
    -z * z
      - 1.26551223
      + t * (1.00002368
        + t * (0.37409196
          + t * (0.09678418
            + t * (-0.18628806
              + t * (0.27886807
                + t * (-1.13520398
                  + t * (1.48851587
                    + t * (-0.82215223 + t * 0.17087277)))))))),
  );
  return x >= 0 ? r : 2 - r;
}

function twoSidedNormalP(z) {
  return Math.min(1, Math.max(0, erfc(Math.abs(z) / Math.SQRT2)));
}

function addCalendarDays(day, delta) {
  const [y, m, d] = day.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + delta));
  return next.toISOString().slice(0, 10);
}

function pearsonPairs(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

/**
 * Optional info-only check for a statistically significant recurring cycle in
 * home-only HRV using calendar-aligned lag autocorrelation with Bonferroni
 * correction. Never escalates alert status.
 */
export function detectHrvCycle(evaluatedDays) {
  if (!Array.isArray(evaluatedDays)) return null;
  const hrvByDay = new Map();
  const hrvValues = [];
  for (const row of evaluatedDays) {
    if (!row || row.isTravel || !Number.isFinite(row.average_hrv)) continue;
    hrvByDay.set(row.day, row.average_hrv);
    hrvValues.push(row.average_hrv);
  }
  if (hrvValues.length < MIN_CYCLE_HOME_NIGHTS) return null;

  const center = median(hrvValues);
  const candidates = [];
  for (const lag of CYCLE_CANDIDATE_LAGS) {
    const xs = [];
    const ys = [];
    for (const [day, value] of hrvByDay.entries()) {
      const targetDay = addCalendarDays(day, lag);
      if (!hrvByDay.has(targetDay)) continue;
      xs.push(value - center);
      ys.push(hrvByDay.get(targetDay) - center);
    }
    if (xs.length < MIN_CYCLE_PAIRS) continue;
    const r = pearsonPairs(xs, ys);
    if (!Number.isFinite(r)) continue;
    candidates.push({ periodDays: lag, r, nPairs: xs.length });
  }
  if (!candidates.length) return null;

  const testedCount = candidates.length;
  let best = null;
  for (const candidate of candidates) {
    if (candidate.r < MIN_CYCLE_CORRELATION) continue;
    const zStat = candidate.r * Math.sqrt(candidate.nPairs);
    const pValue = Math.min(1, twoSidedNormalP(zStat) * testedCount);
    if (pValue < CYCLE_ALPHA && (!best || candidate.r > best.r)) {
      best = {
        detected: true,
        periodDays: candidate.periodDays,
        r: candidate.r,
        nPairs: candidate.nPairs,
        pValue,
        infoOnly: true,
      };
    }
  }
  return best;
}

function emptyMetricSummary(sampleCount, minBaselineN) {
  return {
    value: null,
    baseline: null,
    sigma: null,
    mad: null,
    delta: null,
    z: null,
    flagged: false,
    streak: 0,
    sampleCount,
    minBaselineN,
    sparse: sampleCount < minBaselineN,
  };
}

/**
 * Evaluate Recovery Crash & Snowball Alert state across all loaded sleep history.
 */
export function evaluateRecoveryAlerts(sleepRecords = [], options = {}) {
  const settings = sanitizeTriggerSettings(options);
  const travelThresholdMinutes = Number.isFinite(Number(options.travelThresholdMinutes))
    ? Math.max(60, Number(options.travelThresholdMinutes))
    : DEFAULT_TRAVEL_OFFSET_MINUTES;
  const dismissed = isDayDismissed(options.dismissedDay, options.today);

  const nights = selectLongestLongSleepByDay(sleepRecords);
  const homeOffsetMinutes = detectHomeUtcOffset(nights);
  const homeOffsetLabel = formatUtcOffset(homeOffsetMinutes);

  const homeHrvHistory = [];
  const homeRhrHistory = [];
  const travelNights = [];
  const days = [];

  let prevHomeDay = null;
  let prevHrvStreak = 0;
  let prevRhrStreak = 0;
  let homeNightCount = 0;

  for (const night of nights) {
    const isTravel = isTravelOffset(
      night.utcOffsetMinutes,
      homeOffsetMinutes,
      travelThresholdMinutes,
    );

    if (isTravel) {
      travelNights.push({
        day: night.day,
        utcOffsetMinutes: night.utcOffsetMinutes,
        offsetLabel: formatUtcOffset(night.utcOffsetMinutes),
      });
      days.push({
        ...night,
        isTravel: true,
        hrvBaseline: null,
        rhrBaseline: null,
        hrvSampleCount: homeHrvHistory.length,
        rhrSampleCount: homeRhrHistory.length,
        hrvDelta: null,
        hrvZ: null,
        hrvFlag: false,
        rhrDelta: null,
        rhrZ: null,
        rhrFlag: false,
        hrvStreak: 0,
        rhrStreak: 0,
        combinedStrain: false,
        acuteReason: null,
        rhrOnlyStreak: false,
        severity: 'none',
        status: 'in_control',
        label: 'In Control',
      });
      // Travel nights are excluded from baselines and reset consecutive streaks.
      prevHomeDay = null;
      prevHrvStreak = 0;
      prevRhrStreak = 0;
      continue;
    }

    homeNightCount += 1;

    // Strictly causal rolling windows: prior home nights only (no look-ahead).
    const hrvWindow = homeHrvHistory.slice(-settings.windowDays);
    const rhrWindow = homeRhrHistory.slice(-settings.windowDays);
    const hrvBaseline = hrvWindow.length >= settings.minBaselineN ? madStats(hrvWindow) : null;
    const rhrBaseline = rhrWindow.length >= settings.minBaselineN ? madStats(rhrWindow) : null;

    const hrvDelta = night.average_hrv != null && hrvBaseline
      ? night.average_hrv - hrvBaseline.median
      : null;
    const hrvZ = hrvDelta != null ? hrvDelta / hrvBaseline.sigma : null;
    const hrvFlag = hrvZ != null && hrvZ <= -settings.zThreshold;

    const rhrDelta = night.lowest_heart_rate != null && rhrBaseline
      ? night.lowest_heart_rate - rhrBaseline.median
      : null;
    const rhrZ = rhrDelta != null ? rhrDelta / rhrBaseline.sigma : null;
    const rhrFlag = rhrZ != null && rhrZ >= settings.zThreshold;

    const isConsecutive = prevHomeDay != null && diffCalendarDays(prevHomeDay, night.day) === 1;
    const hrvStreak = hrvFlag ? (isConsecutive ? prevHrvStreak + 1 : 1) : 0;
    const rhrStreak = rhrFlag ? (isConsecutive ? prevRhrStreak + 1 : 1) : 0;

    let status = 'in_control';
    let label = 'In Control';
    let severity = 'none';
    let combinedStrain = false;
    let acuteReason = null;
    let rhrOnlyStreak = false;

    if (hrvStreak >= 2) {
      status = 'reset_now';
      label = 'Reset Now';
      combinedStrain = rhrFlag;
      severity = rhrFlag ? 'high' : 'moderate';
    } else if (hrvFlag || rhrFlag) {
      status = 'watch';
      label = 'Watch';
      combinedStrain = hrvFlag && rhrFlag;
      severity = combinedStrain ? 'high' : 'low';
      acuteReason = combinedStrain ? 'combined' : hrvFlag ? 'hrv_drop' : 'rhr_spike';
      rhrOnlyStreak = !hrvFlag && rhrStreak >= 2;
    }

    days.push({
      ...night,
      isTravel: false,
      hrvBaseline,
      rhrBaseline,
      hrvSampleCount: hrvWindow.length,
      rhrSampleCount: rhrWindow.length,
      hrvDelta,
      hrvZ,
      hrvFlag,
      rhrDelta,
      rhrZ,
      rhrFlag,
      hrvStreak,
      rhrStreak,
      combinedStrain,
      acuteReason,
      rhrOnlyStreak,
      severity,
      status,
      label,
    });

    prevHomeDay = night.day;
    prevHrvStreak = hrvStreak;
    prevRhrStreak = rhrStreak;

    // Append after evaluation so today's reading never enters its own baseline.
    if (night.average_hrv != null) homeHrvHistory.push(night.average_hrv);
    if (night.lowest_heart_rate != null) homeRhrHistory.push(night.lowest_heart_rate);
  }

  const latest = days.length ? days[days.length - 1] : null;
  const cycle = detectHrvCycle(days);

  if (!latest) {
    return {
      status: 'in_control',
      label: 'In Control',
      severity: 'none',
      combinedStrain: false,
      acuteReason: null,
      rhrOnlyStreak: false,
      dismissed,
      settings,
      homeOffsetMinutes,
      homeOffsetLabel,
      totalNights: 0,
      homeNightCount: 0,
      travelNightCount: 0,
      travelNights: [],
      travelExcludedLatest: false,
      sparseHistory: true,
      hrv: emptyMetricSummary(0, settings.minBaselineN),
      rhr: emptyMetricSummary(0, settings.minBaselineN),
      latestDay: null,
      latest: null,
      cycle: null,
      days: [],
    };
  }

  const hrv = {
    value: latest.average_hrv,
    baseline: latest.hrvBaseline?.median ?? null,
    sigma: latest.hrvBaseline?.sigma ?? null,
    mad: latest.hrvBaseline?.mad ?? null,
    delta: latest.hrvDelta,
    z: latest.hrvZ,
    flagged: latest.hrvFlag,
    streak: latest.hrvStreak,
    sampleCount: latest.hrvSampleCount,
    minBaselineN: settings.minBaselineN,
    sparse: !latest.isTravel && latest.hrvBaseline == null,
  };
  const rhr = {
    value: latest.lowest_heart_rate,
    baseline: latest.rhrBaseline?.median ?? null,
    sigma: latest.rhrBaseline?.sigma ?? null,
    mad: latest.rhrBaseline?.mad ?? null,
    delta: latest.rhrDelta,
    z: latest.rhrZ,
    flagged: latest.rhrFlag,
    streak: latest.rhrStreak,
    sampleCount: latest.rhrSampleCount,
    minBaselineN: settings.minBaselineN,
    sparse: !latest.isTravel && latest.rhrBaseline == null,
  };
  const sparseHistory = !latest.isTravel && hrv.sparse && rhr.sparse;

  return {
    status: latest.status,
    label: latest.label,
    severity: latest.severity,
    combinedStrain: latest.combinedStrain,
    acuteReason: latest.acuteReason,
    rhrOnlyStreak: latest.rhrOnlyStreak,
    dismissed,
    settings,
    homeOffsetMinutes,
    homeOffsetLabel,
    totalNights: nights.length,
    homeNightCount,
    travelNightCount: travelNights.length,
    travelNights,
    travelExcludedLatest: latest.isTravel,
    sparseHistory,
    hrv,
    rhr,
    latestDay: latest.day,
    latest,
    cycle,
    days,
  };
}
