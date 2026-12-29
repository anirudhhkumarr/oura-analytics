import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_TRIGGER_SETTINGS,
  detectHomeUtcOffset,
  evaluateRecoveryAlerts,
  isDayDismissed,
  isTravelOffset,
  madStats,
  parseUtcOffsetMinutes,
  sanitizeTriggerSettings,
  selectLongestLongSleepByDay,
} from './triggers.js';

function dayStr(baseDay, offsetDays) {
  const [y, m, d] = baseDay.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + offsetDays)).toISOString().slice(0, 10);
}

function makeSleep(day, {
  hrv = 60,
  rhr = 52,
  offset = '-08:00',
  type = 'long_sleep',
  duration = 28_800,
  bedtimeHour = '23:00:00',
} = {}) {
  return {
    day,
    type,
    total_sleep_duration: duration,
    bedtime_start: `${day}T${bedtimeHour}${offset}`,
    average_hrv: hrv,
    lowest_heart_rate: rhr,
  };
}

function buildHomeSeries(count, {
  startDay = '2026-11-01',
  hrvValues,
  rhrValues,
  hrvFn = (i) => 60 + ((i % 3) - 1) * 2, // 58, 60, 62 -> median 60, MAD 2, sigma ~2.965
  rhrFn = (i) => 52 + ((i % 3) - 1),     // 51, 52, 53 -> median 52, MAD 1, sigma ~1.483
  offsetFn = () => '-08:00',
} = {}) {
  return Array.from({ length: count }, (_, i) => {
    const day = dayStr(startDay, i);
    return makeSleep(day, {
      hrv: hrvValues ? hrvValues[i] : hrvFn(i),
      rhr: rhrValues ? rhrValues[i] : rhrFn(i),
      offset: offsetFn(i, day),
    });
  });
}

describe('parseUtcOffsetMinutes & travel helpers', () => {
  it('parses ISO offsets and Z accurately', () => {
    assert.equal(parseUtcOffsetMinutes('2026-12-01T23:15:00-08:00'), -480);
    assert.equal(parseUtcOffsetMinutes('2026-07-01T23:15:00-07:00'), -420);
    assert.equal(parseUtcOffsetMinutes('2026-12-01T23:15:00+05:30'), 330);
    assert.equal(parseUtcOffsetMinutes('2026-12-01T23:15:00+0530'), 330);
    assert.equal(parseUtcOffsetMinutes('2026-12-01T23:15:00Z'), 0);
    assert.equal(parseUtcOffsetMinutes('2026-12-01T23:15:00'), null);
    assert.equal(parseUtcOffsetMinutes('invalid'), null);
  });

  it('keeps 1-hour DST shifts as home and flags >= 2h shifts as travel', () => {
    assert.equal(isTravelOffset(-420, -480), false); // -07:00 vs -08:00 (60m DST)
    assert.equal(isTravelOffset(-480, -420), false);
    assert.equal(isTravelOffset(-360, -480), true);  // -06:00 vs -08:00 (120m exact boundary)
    assert.equal(isTravelOffset(-300, -480), true);  // -05:00 vs -08:00 (180m)
    assert.equal(isTravelOffset(60, -480), true);    // +01:00 vs -08:00
    assert.equal(isTravelOffset(null, -480), false);
  });

  it('selects only the longest long_sleep per day and ignores naps/sleep/rest', () => {
    const records = [
      makeSleep('2026-12-01', { type: 'long_sleep', duration: 24_000, hrv: 50, offset: '-08:00' }),
      makeSleep('2026-12-01', { type: 'long_sleep', duration: 29_000, hrv: 64, offset: '-08:00' }),
      makeSleep('2026-12-01', { type: 'nap', duration: 32_000, hrv: 15, offset: '+09:00' }),
      makeSleep('2026-12-01', { type: 'sleep', duration: 35_000, hrv: 12, offset: '+09:00' }),
      makeSleep('2026-12-01', { type: 'rest', duration: 35_000, hrv: 10, offset: '+09:00' }),
      makeSleep('2026-12-02', { type: 'nap', duration: 5_400, hrv: 20, offset: '+09:00' }),
    ];
    const nights = selectLongestLongSleepByDay(records);
    assert.equal(nights.length, 1);
    assert.equal(nights[0].day, '2026-12-01');
    assert.equal(nights[0].average_hrv, 64);
    assert.equal(nights[0].utcOffsetMinutes, -480);
  });

  it('detects modal home offset across history', () => {
    const nights = [
      { day: '2026-12-01', utcOffsetMinutes: -480 },
      { day: '2026-12-02', utcOffsetMinutes: -480 },
      { day: '2026-12-03', utcOffsetMinutes: -480 },
      { day: '2026-12-04', utcOffsetMinutes: -300 },
      { day: '2026-12-05', utcOffsetMinutes: -300 },
    ];
    assert.equal(detectHomeUtcOffset(nights), -480);
  });
});

describe('causal rolling median/MAD baselines and sparse fallback', () => {
  it('computes median/MAD with a scale-free safety floor for constant windows', () => {
    const flat = madStats([60, 60, 60, 60, 60, 60, 60]);
    assert.equal(flat.median, 60);
    assert.equal(flat.mad, 0);
    assert.equal(flat.floorApplied, true);
    assert.equal(flat.sigma, 1.2); // 2% of 60

    const varied = madStats([58, 60, 62, 58, 60, 62, 60]);
    assert.equal(varied.median, 60);
    assert.equal(varied.mad, 2);
    assert.equal(varied.floorApplied, false);
    assert.ok(Math.abs(varied.sigma - 2.9652) < 0.001);
  });

  it('uses strictly causal past-only baselines (no look-ahead)', () => {
    const base = buildHomeSeries(15);
    const withExtremeFuture = [
      ...base,
      makeSleep(dayStr('2026-11-01', 15), { hrv: 10, rhr: 90 }),
      makeSleep(dayStr('2026-11-01', 16), { hrv: 120, rhr: 35 }),
    ];
    const r1 = evaluateRecoveryAlerts(base);
    const r2 = evaluateRecoveryAlerts(withExtremeFuture);
    for (let i = 0; i < base.length; i += 1) {
      assert.deepEqual(r2.days[i].hrvBaseline, r1.days[i].hrvBaseline);
      assert.deepEqual(r2.days[i].rhrBaseline, r1.days[i].rhrBaseline);
      assert.equal(r2.days[i].hrvZ, r1.days[i].hrvZ);
      assert.equal(r2.days[i].rhrZ, r1.days[i].rhrZ);
      assert.equal(r2.days[i].status, r1.days[i].status);
    }
  });

  it('falls back to In Control with sparseHistory when fewer than minBaselineN prior home nights exist', () => {
    assert.equal(evaluateRecoveryAlerts([]).sparseHistory, true);

    const sevenNights = buildHomeSeries(7);
    // Replace latest night (7th) with extreme crash — only 6 prior home nights exist.
    sevenNights[6] = makeSleep(sevenNights[6].day, { hrv: 20, rhr: 80 });
    const sparseRes = evaluateRecoveryAlerts(sevenNights, { minBaselineN: 7 });
    assert.equal(sparseRes.sparseHistory, true);
    assert.equal(sparseRes.status, 'in_control');
    assert.equal(sparseRes.hrv.sampleCount, 6);
    assert.equal(sparseRes.hrv.baseline, null);

    // Adding one prior home night (8 total, 7 prior) enables reliable alerting.
    const eightNights = buildHomeSeries(8);
    eightNights[7] = makeSleep(eightNights[7].day, { hrv: 20, rhr: 80 });
    const readyRes = evaluateRecoveryAlerts(eightNights, { minBaselineN: 7 });
    assert.equal(readyRes.sparseHistory, false);
    assert.equal(readyRes.hrv.sampleCount, 7);
    assert.equal(readyRes.status, 'watch');
    assert.equal(readyRes.combinedStrain, true);
  });

  it('avoids false alarms on +/-1 jitter when baseline is constant', () => {
    const flatHistory = buildHomeSeries(12, {
      hrvFn: () => 60,
      rhrFn: () => 52,
    });
    flatHistory.push(makeSleep(dayStr('2026-11-01', 12), { hrv: 59, rhr: 53 }));
    const res = evaluateRecoveryAlerts(flatHistory);
    assert.equal(res.status, 'in_control');
    assert.equal(res.hrv.flagged, false);
    assert.equal(res.rhr.flagged, false);
  });
});

describe('alert classification states and streaks', () => {
  it('returns In Control when HRV and RHR are within baseline', () => {
    const history = buildHomeSeries(14);
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 61, rhr: 51 }));
    const res = evaluateRecoveryAlerts(history);
    assert.equal(res.status, 'in_control');
    assert.equal(res.label, 'In Control');
    assert.equal(res.combinedStrain, false);
    assert.equal(res.hrv.streak, 0);
    assert.equal(res.rhr.streak, 0);
  });

  it('returns Watch on Day 1 HRV-only drop', () => {
    const history = buildHomeSeries(14);
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 50, rhr: 52 }));
    const res = evaluateRecoveryAlerts(history);
    assert.equal(res.status, 'watch');
    assert.equal(res.acuteReason, 'hrv_drop');
    assert.equal(res.combinedStrain, false);
    assert.equal(res.hrv.flagged, true);
    assert.equal(res.hrv.streak, 1);
    assert.equal(res.rhr.flagged, false);
  });

  it('returns Watch on Day 1 RHR-only spike', () => {
    const history = buildHomeSeries(14);
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 60, rhr: 58 }));
    const res = evaluateRecoveryAlerts(history);
    assert.equal(res.status, 'watch');
    assert.equal(res.acuteReason, 'rhr_spike');
    assert.equal(res.combinedStrain, false);
    assert.equal(res.hrv.flagged, false);
    assert.equal(res.rhr.flagged, true);
    assert.equal(res.rhr.streak, 1);
  });

  it('marks Day 1 HRV drop + RHR spike as high acute strain Watch', () => {
    const history = buildHomeSeries(14);
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 50, rhr: 58 }));
    const res = evaluateRecoveryAlerts(history);
    assert.equal(res.status, 'watch');
    assert.equal(res.acuteReason, 'combined');
    assert.equal(res.combinedStrain, true);
    assert.equal(res.severity, 'high');
  });

  it('escalates to Reset Now on 2+ consecutive home nights with HRV drop', () => {
    const history = buildHomeSeries(14);
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 50, rhr: 52 }));
    history.push(makeSleep(dayStr('2026-11-01', 15), { hrv: 48, rhr: 52 }));
    const hrvOnlyReset = evaluateRecoveryAlerts(history);
    assert.equal(hrvOnlyReset.status, 'reset_now');
    assert.equal(hrvOnlyReset.label, 'Reset Now');
    assert.equal(hrvOnlyReset.hrv.streak, 2);
    assert.equal(hrvOnlyReset.combinedStrain, false);
    assert.equal(hrvOnlyReset.severity, 'moderate');

    // Add a 3rd night where RHR is also elevated -> high urgency combined Reset Now.
    history.push(makeSleep(dayStr('2026-11-01', 16), { hrv: 47, rhr: 59 }));
    const combinedReset = evaluateRecoveryAlerts(history);
    assert.equal(combinedReset.status, 'reset_now');
    assert.equal(combinedReset.hrv.streak, 3);
    assert.equal(combinedReset.combinedStrain, true);
    assert.equal(combinedReset.severity, 'high');
  });

  it('keeps multi-day RHR-only streaks at Watch (never escalates to Reset Now)', () => {
    const history = buildHomeSeries(14);
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 60, rhr: 58 }));
    history.push(makeSleep(dayStr('2026-11-01', 15), { hrv: 60, rhr: 59 }));
    history.push(makeSleep(dayStr('2026-11-01', 16), { hrv: 61, rhr: 58 }));
    const res = evaluateRecoveryAlerts(history);
    assert.equal(res.status, 'watch');
    assert.equal(res.rhrOnlyStreak, true);
    assert.equal(res.rhr.streak, 3);
    assert.equal(res.hrv.streak, 0);
  });
});

describe('DST-safe travel exclusion and missing-date streak resets', () => {
  it('keeps 1-hour DST shifts classified as home and preserves streaks', () => {
    const history = buildHomeSeries(12, {
      offsetFn: (i) => (i < 7 ? '-08:00' : '-07:00'),
    });
    history.push(makeSleep(dayStr('2026-11-01', 12), { hrv: 49, rhr: 52, offset: '-07:00' }));
    history.push(makeSleep(dayStr('2026-11-01', 13), { hrv: 48, rhr: 52, offset: '-07:00' }));
    const res = evaluateRecoveryAlerts(history);
    assert.equal(res.travelNightCount, 0);
    assert.equal(res.status, 'reset_now');
    assert.equal(res.hrv.streak, 2);
  });

  it('excludes travel nights (>= 2h shift) from baselines and resets streaks across travel', () => {
    const history = buildHomeSeries(12);
    // Extreme Day 1 drop at home, then travel night with wild HRV/RHR, then Day 2 drop at home.
    history.push(makeSleep(dayStr('2026-11-01', 12), { hrv: 48, rhr: 52, offset: '-08:00' }));
    history.push(makeSleep(dayStr('2026-11-01', 13), { hrv: 15, rhr: 85, offset: '-05:00' }));
    const onTravel = evaluateRecoveryAlerts(history);
    assert.equal(onTravel.travelExcludedLatest, true);
    assert.equal(onTravel.travelNightCount, 1);
    assert.equal(onTravel.status, 'in_control');
    assert.equal(onTravel.hrv.streak, 0);

    // Return home with low HRV: streak resets to 1 (Watch), and travel night did not skew baseline.
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 48, rhr: 52, offset: '-08:00' }));
    const afterReturn = evaluateRecoveryAlerts(history);
    assert.equal(afterReturn.travelExcludedLatest, false);
    assert.equal(afterReturn.travelNightCount, 1);
    assert.equal(afterReturn.status, 'watch');
    assert.equal(afterReturn.hrv.streak, 1);
    assert.equal(afterReturn.hrv.baseline, 60);
    assert.equal(afterReturn.homeNightCount, 14);
  });

  it('resets consecutive-day streaks across missing calendar dates', () => {
    const history = buildHomeSeries(14);
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 48, rhr: 52 }));
    // Skip day +15 completely!
    history.push(makeSleep(dayStr('2026-11-01', 16), { hrv: 47, rhr: 52 }));
    const res = evaluateRecoveryAlerts(history);
    assert.equal(res.status, 'watch');
    assert.equal(res.hrv.streak, 1);
  });

  it('ignores naps and rest records when evaluating travel and HRV streaks', () => {
    const history = buildHomeSeries(12);
    history.push(makeSleep(dayStr('2026-11-01', 12), { hrv: 48, rhr: 52, offset: '-08:00' }));
    // Nap on the same day with foreign offset and longer dummy duration must be ignored.
    history.push(makeSleep(dayStr('2026-11-01', 12), {
      type: 'nap',
      duration: 50_000,
      hrv: 100,
      rhr: 40,
      offset: '+09:00',
    }));
    history.push(makeSleep(dayStr('2026-11-01', 13), { hrv: 47, rhr: 52, offset: '-08:00' }));
    const res = evaluateRecoveryAlerts(history);
    assert.equal(res.travelNightCount, 0);
    assert.equal(res.status, 'reset_now');
    assert.equal(res.hrv.streak, 2);
  });
});

describe('dismiss-for-today, sensitivity tuning, and info-only HRV cycle', () => {
  it('dismisses only for the matching calendar day', () => {
    const history = buildHomeSeries(14);
    history.push(makeSleep(dayStr('2026-11-01', 14), { hrv: 48, rhr: 52 }));
    assert.equal(isDayDismissed('2026-11-15', '2026-11-15'), true);
    assert.equal(isDayDismissed('2026-11-15', '2026-11-16'), false);

    const dismissed = evaluateRecoveryAlerts(history, {
      today: '2026-11-15',
      dismissedDay: '2026-11-15',
    });
    assert.equal(dismissed.status, 'watch');
    assert.equal(dismissed.dismissed, true);

    const nextDay = evaluateRecoveryAlerts(history, {
      today: '2026-11-16',
      dismissedDay: '2026-11-15',
    });
    assert.equal(nextDay.dismissed, false);
  });

  it('responds to zThreshold and windowDays adjustments and sanitizes invalid settings', () => {
    const defaults = sanitizeTriggerSettings({ windowDays: 999, zThreshold: -5, minBaselineN: 0 });
    assert.equal(defaults.windowDays, 180);
    assert.equal(defaults.zThreshold, 0.5);
    assert.equal(defaults.minBaselineN, 3);
    assert.deepEqual(sanitizeTriggerSettings(null), DEFAULT_TRIGGER_SETTINGS);

    // Sensitivity cutoff: baseline median=60, sigma=2.9652; HRV=55 => z = -1.686.
    const history = buildHomeSeries(15);
    history.push(makeSleep(dayStr('2026-11-01', 15), { hrv: 55, rhr: 52 }));
    assert.equal(evaluateRecoveryAlerts(history, { zThreshold: 1.5 }).status, 'watch');
    assert.equal(evaluateRecoveryAlerts(history, { zThreshold: 2.0 }).status, 'in_control');

    // Rolling window shifts baseline: 20 nights at 70, then 14 nights at 50, latest is 50.
    const shifted = buildHomeSeries(34, {
      hrvFn: (i) => (i < 20 ? 70 : 50),
      rhrFn: () => 52,
    });
    shifted.push(makeSleep(dayStr('2026-11-01', 34), { hrv: 50, rhr: 52 }));
    assert.equal(evaluateRecoveryAlerts(shifted, { windowDays: 14 }).hrv.baseline, 50);
    assert.equal(evaluateRecoveryAlerts(shifted, { windowDays: 14 }).status, 'in_control');
    assert.equal(evaluateRecoveryAlerts(shifted, { windowDays: 34 }).hrv.baseline, 70);
    assert.equal(evaluateRecoveryAlerts(shifted, { windowDays: 34 }).status, 'reset_now');
  });

  it('surfaces a subtle info-only recurring HRV cycle without escalating alert status', () => {
    const cyclic = buildHomeSeries(56, {
      hrvFn: (i) => Math.round(60 + 8 * Math.sin((2 * Math.PI * i) / 7)),
      rhrFn: () => 52,
    });
    const res = evaluateRecoveryAlerts(cyclic);
    assert.equal(res.status, 'in_control');
    assert.ok(res.cycle);
    assert.equal(res.cycle.detected, true);
    assert.equal(res.cycle.infoOnly, true);
    assert.equal(res.cycle.periodDays, 7);
    assert.ok(res.cycle.r > 0.7);
  });
});
