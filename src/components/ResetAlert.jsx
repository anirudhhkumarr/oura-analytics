import { useState } from 'react';
import { DEFAULT_TRIGGER_SETTINGS } from '../lib/triggers.js';

const WINDOW_OPTIONS = [14, 21, 28, 45, 60, 90];
const SENSITIVITY_OPTIONS = [
  { value: 1.0, label: 'Very high' },
  { value: 1.25, label: 'High' },
  { value: 1.5, label: 'Balanced' },
  { value: 1.75, label: 'Moderate' },
  { value: 2.0, label: 'Low' },
  { value: 2.5, label: 'Very low' },
];

function formatNumber(value, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * (10 ** digits)) / (10 ** digits);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(digits);
}

function formatSigned(value, unit, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${formatNumber(value, digits)} ${unit}`;
}

function headlineFor(alert) {
  if (alert.status === 'reset_now') {
    if (alert.combinedStrain) {
      return `HRV low for ${alert.hrv.streak} nights and RHR elevated`;
    }
    return `HRV below baseline for ${alert.hrv.streak} nights`;
  }
  if (alert.status === 'watch') {
    if (alert.acuteReason === 'combined') {
      return 'HRV down and RHR up today';
    }
    if (alert.rhrOnlyStreak) {
      return `RHR elevated for ${alert.rhr.streak} nights`;
    }
    if (alert.acuteReason === 'hrv_drop') {
      return 'HRV dipped below your usual range';
    }
    return 'RHR higher than usual';
  }
  if (alert.travelExcludedLatest) return 'Paused while traveling';
  if (alert.sparseHistory) return 'Learning your baseline';
  return 'Within your usual range';
}

function metricSummaryText(metric, unit, label) {
  if (metric.value == null) return `${label}: —`;
  return `${label} ${formatNumber(metric.value)} ${unit}`;
}

function MetricRow({ title, metric, unit }) {
  const flaggedClass = metric.flagged ? ' is-flagged' : '';
  return (
    <div className={`reset-metric${flaggedClass}`}>
      <div className="reset-metric-top">
        <span className="reset-metric-label">{title}</span>
        {metric.streak >= 2 ? (
          <span className="reset-chip">{metric.streak} nights</span>
        ) : null}
      </div>
      {metric.value == null ? (
        <div className="reset-metric-main muted">—</div>
      ) : metric.sparse || metric.baseline == null ? (
        <div className="reset-metric-main">
          <strong>{formatNumber(metric.value)} {unit}</strong>
        </div>
      ) : (
        <div className="reset-metric-main">
          <strong>{formatNumber(metric.value)} {unit}</strong>
          <span className="reset-metric-sub">
            Usual {formatNumber(metric.baseline)} {unit} ({formatSigned(metric.delta, unit)})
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
  const sensitivityChoices = SENSITIVITY_OPTIONS.some((opt) => opt.value === settings.zThreshold)
    ? SENSITIVITY_OPTIONS
    : [...SENSITIVITY_OPTIONS, { value: settings.zThreshold, label: 'Custom' }]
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
                {days} nights
              </option>
            ))}
          </select>
        </label>
        <label className="field" htmlFor="reset-z-select">
          <span>Sensitivity</span>
          <select
            id="reset-z-select"
            value={String(settings.zThreshold)}
            onChange={(e) => onSettingsChange({ zThreshold: Number(e.target.value) })}
          >
            {sensitivityChoices.map((opt) => (
              <option key={opt.value} value={String(opt.value)}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="reset-settings-foot">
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
            Reset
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
  const cycleNote = alert.cycle?.detected
    ? `Notable ~${alert.cycle.periodDays}-day HRV rhythm`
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
              {isDismissed ? 'Dismissed for today.' : headlineFor(alert)}
            </span>
            {!isDismissed && !alert.sparseHistory && !alert.travelExcludedLatest ? (
              <span className="reset-compact-metrics">
                {metricSummaryText(alert.hrv, 'ms', 'HRV')}
                {' · '}
                {metricSummaryText(alert.rhr, 'bpm', 'RHR')}
              </span>
            ) : null}
            {!isDismissed && cycleNote ? (
              <span className="reset-compact-metrics">{cycleNote}</span>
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
              <span className="reset-badge badge-combined">Elevated</span>
            ) : null}
            {alert.latestDay ? (
              <span className="reset-date">{alert.latestDay}</span>
            ) : null}
          </div>
          <h2 className="reset-title">{headlineFor(alert)}</h2>
        </div>
        <div className="reset-actions">
          <button type="button" className="reset-btn-sm" onClick={onDismissToday}>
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
        <MetricRow title="Overnight HRV" metric={alert.hrv} unit="ms" />
        <MetricRow title="Resting Heart Rate" metric={alert.rhr} unit="bpm" />
      </div>

      {cycleNote ? (
        <div className="reset-notes">
          <p className="reset-note reset-note-info">{cycleNote}</p>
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
