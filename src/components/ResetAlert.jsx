import { useState } from 'react';
import { DEFAULT_TRIGGER_SETTINGS } from '../lib/triggers.js';

const WINDOW_OPTIONS = [14, 21, 28, 45, 60, 90];
const Z_OPTIONS = [
  { value: 1.0, label: '1.0σ (Very sensitive)' },
  { value: 1.25, label: '1.25σ (Sensitive)' },
  { value: 1.5, label: '1.5σ (Balanced)' },
  { value: 1.75, label: '1.75σ (Moderate)' },
  { value: 2.0, label: '2.0σ (Strict)' },
  { value: 2.5, label: '2.5σ (Very strict)' },
];

function formatNumber(value, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * (10 ** digits)) / (10 ** digits);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(digits);
}

function formatSigned(value, unit, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${formatNumber(value, digits)}${unit}`;
}

function formatZ(value) {
  if (!Number.isFinite(value)) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${value.toFixed(2)}σ`;
}

function formatPValue(p) {
  if (!Number.isFinite(p)) return '—';
  if (p < 0.001) return '<0.001';
  return p.toFixed(3);
}

function headlineFor(alert) {
  if (alert.status === 'reset_now') {
    if (alert.combinedStrain) {
      return `Multi-day HRV drop (${alert.hrv.streak} nights) + elevated RHR — take a recovery reset`;
    }
    return `Multi-day HRV drop (${alert.hrv.streak} consecutive home nights below baseline)`;
  }
  if (alert.status === 'watch') {
    if (alert.acuteReason === 'combined') {
      return 'Acute strain: HRV drop + RHR spike (Day 1)';
    }
    if (alert.rhrOnlyStreak) {
      return `RHR elevated ${alert.rhr.streak} consecutive nights — holding at Watch`;
    }
    if (alert.acuteReason === 'hrv_drop') {
      return 'Acute HRV drop below baseline (Day 1)';
    }
    return 'Acute RHR spike above baseline';
  }
  if (alert.travelExcludedLatest) {
    return 'Travel night excluded from baseline & streak';
  }
  if (alert.sparseHistory) {
    return `Building baseline (${alert.hrv.sampleCount}/${alert.settings.minBaselineN} prior home nights)`;
  }
  return 'HRV and RHR within personal baseline';
}

function metricSummaryText(metric, unit, label) {
  if (metric.value == null) return `${label}: —`;
  if (metric.sparse || metric.baseline == null) {
    return `${label}: ${formatNumber(metric.value)} ${unit}`;
  }
  return `${label}: ${formatNumber(metric.value)} vs ${formatNumber(metric.baseline)} ${unit} (${formatZ(metric.z)})`;
}

function MetricRow({ title, metric, unit, showStreak }) {
  const flaggedClass = metric.flagged ? ' is-flagged' : '';
  return (
    <div className={`reset-metric${flaggedClass}`}>
      <div className="reset-metric-top">
        <span className="reset-metric-label">{title}</span>
        {showStreak && metric.streak > 0 ? (
          <span className="reset-chip">
            {metric.streak} {metric.streak === 1 ? 'night' : 'nights'}
          </span>
        ) : null}
      </div>
      {metric.value == null ? (
        <div className="reset-metric-main muted">No reading on latest home night</div>
      ) : metric.sparse || metric.baseline == null ? (
        <div className="reset-metric-main">
          <strong>{formatNumber(metric.value)} {unit}</strong>
          <span className="reset-metric-sub">
            Need {metric.minBaselineN} prior home nights ({metric.sampleCount} available)
          </span>
        </div>
      ) : (
        <div className="reset-metric-main">
          <strong>{formatNumber(metric.value)} {unit}</strong>
          <span className="reset-metric-sub">
            vs {formatNumber(metric.baseline)} {unit} baseline · {formatSigned(metric.delta, ` ${unit}`)} ({formatZ(metric.z)})
          </span>
        </div>
      )}
    </div>
  );
}

function SettingsDrawer({ settings, onSettingsChange, onClose }) {
  const isDefault = (
    settings.windowDays === DEFAULT_TRIGGER_SETTINGS.windowDays
    && settings.zThreshold === DEFAULT_TRIGGER_SETTINGS.zThreshold
  );
  const windowChoices = WINDOW_OPTIONS.includes(settings.windowDays)
    ? WINDOW_OPTIONS
    : [...WINDOW_OPTIONS, settings.windowDays].sort((a, b) => a - b);
  const zChoices = Z_OPTIONS.some((opt) => opt.value === settings.zThreshold)
    ? Z_OPTIONS
    : [...Z_OPTIONS, { value: settings.zThreshold, label: `${settings.zThreshold}σ (Custom)` }]
      .sort((a, b) => a.value - b.value);

  return (
    <div id="reset-alert-settings" className="reset-settings">
      <div className="reset-settings-grid">
        <label className="field" htmlFor="reset-window-select">
          <span>Baseline window</span>
          <select
            id="reset-window-select"
            value={String(settings.windowDays)}
            onChange={(e) => onSettingsChange({ windowDays: Number(e.target.value) })}
          >
            {windowChoices.map((days) => (
              <option key={days} value={String(days)}>
                {days} home nights
              </option>
            ))}
          </select>
        </label>
        <label className="field" htmlFor="reset-z-select">
          <span>Sensitivity threshold (z)</span>
          <select
            id="reset-z-select"
            value={String(settings.zThreshold)}
            onChange={(e) => onSettingsChange({ zThreshold: Number(e.target.value) })}
          >
            {zChoices.map((opt) => (
              <option key={opt.value} value={String(opt.value)}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="reset-settings-foot">
        <span className="reset-note">
          Causal rolling median + MAD (1.4826 × MAD). Only these preferences are stored in localStorage.
        </span>
        <div className="reset-settings-actions">
          <button
            type="button"
            className="ghost reset-btn-sm"
            disabled={isDefault}
            onClick={() => onSettingsChange({
              windowDays: DEFAULT_TRIGGER_SETTINGS.windowDays,
              zThreshold: DEFAULT_TRIGGER_SETTINGS.zThreshold,
            })}
          >
            Reset defaults
          </button>
          <button type="button" className="ghost reset-btn-sm" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export default function ResetAlert({
  alert,
  onDismissToday,
  onRestoreDismiss,
  onSettingsChange,
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);

  if (!alert || !alert.totalNights) return null;

  const isDismissed = alert.dismissed && alert.status !== 'in_control';
  const role = alert.status === 'reset_now' && !isDismissed ? 'alert' : 'status';
  const compact = alert.status === 'in_control' || isDismissed;

  const travelNote = alert.travelExcludedLatest
    ? `Latest night (${alert.latestDay}) flagged as travel (≥2h from ${alert.homeOffsetLabel}) and excluded from baselines and streaks.${
      alert.travelNightCount > 1 ? ` ${alert.travelNightCount} total travel nights ignored.` : ''
    }`
    : alert.travelNightCount > 0
      ? `${alert.travelNightCount} travel ${alert.travelNightCount === 1 ? 'night' : 'nights'} ignored (≥2h from ${alert.homeOffsetLabel}; 1h DST shifts stay home).`
      : null;

  const sparseNote = alert.sparseHistory
    ? `History is too sparse for reliable baseline detection (${alert.homeNightCount} home ${alert.homeNightCount === 1 ? 'night' : 'nights'} loaded; need ${alert.settings.minBaselineN} prior home nights).`
    : null;

  const rhrPolicyNote = alert.rhrOnlyStreak
    ? 'RHR-only streaks stay at Watch because heart-rate spikes are acute and often rebound.'
    : null;

  const cycleNote = alert.cycle?.detected
    ? `Info only: recurring ~${alert.cycle.periodDays}-day HRV rhythm detected (r = ${alert.cycle.r.toFixed(2)}, n = ${alert.cycle.nPairs}, p = ${formatPValue(alert.cycle.pValue)}). Does not escalate alert status.`
    : null;

  if (compact) {
    const stateClass = isDismissed ? 'is-dismissed' : 'is-in-control';
    return (
      <section className={`reset-alert ${stateClass}`} role={role} aria-label="Recovery alert status">
        <div className="reset-compact-row">
          <div className="reset-compact-main">
            <span className={`reset-badge ${isDismissed ? 'badge-muted' : 'badge-ok'}`}>
              {isDismissed ? `${alert.label} (dismissed)` : 'In Control'}
            </span>
            <span className="reset-compact-text">
              {isDismissed
                ? 'Dismissed for today.'
                : headlineFor(alert)}
            </span>
            {!isDismissed && !alert.sparseHistory && !alert.travelExcludedLatest ? (
              <span className="reset-compact-metrics">
                {metricSummaryText(alert.hrv, 'ms', 'HRV')}
                {' · '}
                {metricSummaryText(alert.rhr, 'bpm', 'RHR')}
              </span>
            ) : null}
          </div>
          <div className="reset-actions">
            {isDismissed ? (
              <button type="button" className="ghost reset-btn-sm" onClick={onRestoreDismiss}>
                Show
              </button>
            ) : null}
            <button
              type="button"
              className="ghost reset-btn-sm"
              aria-expanded={settingsOpen}
              aria-controls="reset-alert-settings"
              onClick={() => setSettingsOpen((open) => !open)}
            >
              Settings
            </button>
          </div>
        </div>
        {!isDismissed && (travelNote || sparseNote || cycleNote) ? (
          <div className="reset-notes">
            {sparseNote ? <p className="reset-note">{sparseNote}</p> : null}
            {travelNote ? <p className="reset-note">{travelNote}</p> : null}
            {cycleNote ? <p className="reset-note reset-note-info">{cycleNote}</p> : null}
          </div>
        ) : null}
        {settingsOpen ? (
          <SettingsDrawer
            settings={alert.settings}
            onSettingsChange={onSettingsChange}
            onClose={() => setSettingsOpen(false)}
          />
        ) : null}
      </section>
    );
  }

  const stateClass = alert.status === 'reset_now' ? 'is-reset-now' : 'is-watch';
  const badgeClass = alert.status === 'reset_now' ? 'badge-reset' : 'badge-watch';

  return (
    <section
      className={`reset-alert ${stateClass}${alert.combinedStrain ? ' is-combined' : ''}`}
      role={role}
      aria-label={`Recovery alert: ${alert.label}`}
    >
      <div className="reset-head">
        <div className="reset-head-main">
          <div className="reset-badges">
            <span className={`reset-badge ${badgeClass}`}>{alert.label}</span>
            {alert.combinedStrain ? (
              <span className="reset-badge badge-combined">
                {alert.status === 'reset_now' ? 'HRV↓ + RHR↑ · High urgency' : 'HRV↓ + RHR↑ · Elevated acute strain'}
              </span>
            ) : null}
            {alert.latestDay ? (
              <span className="reset-date">Latest night: {alert.latestDay}</span>
            ) : null}
          </div>
          <h2 className="reset-title">{headlineFor(alert)}</h2>
        </div>
        <div className="reset-actions">
          <button
            type="button"
            className="reset-btn-sm"
            onClick={onDismissToday}
          >
            Dismiss for today
          </button>
          <button
            type="button"
            className="ghost reset-btn-sm"
            aria-expanded={settingsOpen}
            aria-controls="reset-alert-settings"
            onClick={() => setSettingsOpen((open) => !open)}
          >
            Settings
          </button>
        </div>
      </div>

      <div className="reset-metrics-grid">
        <MetricRow title="Overnight HRV" metric={alert.hrv} unit="ms" showStreak />
        <MetricRow title="Resting Heart Rate" metric={alert.rhr} unit="bpm" showStreak={alert.rhr.streak > 0} />
      </div>

      <div className="reset-notes">
        <p className="reset-note">
          Window: prior {alert.settings.windowDays} home nights · Cutoff: ±{alert.settings.zThreshold}σ (median / 1.4826 × MAD).
        </p>
        {rhrPolicyNote ? <p className="reset-note">{rhrPolicyNote}</p> : null}
        {sparseNote ? <p className="reset-note">{sparseNote}</p> : null}
        {travelNote ? <p className="reset-note">{travelNote}</p> : null}
        {cycleNote ? <p className="reset-note reset-note-info">{cycleNote}</p> : null}
      </div>

      {settingsOpen ? (
        <SettingsDrawer
          settings={alert.settings}
          onSettingsChange={onSettingsChange}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </section>
  );
}
