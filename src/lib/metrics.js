export const COLORS = [
  '#74e6cb', '#9fb8ff', '#ffc978', '#f4a4c0', '#8fd3ff', '#c5f0a4',
  '#ffb38a', '#b8a6ff', '#7ddea3', '#f0d27a', '#9ad7d0', '#e8a0ff',
];

export const CLUSTER_COLORS = ['#74e6cb', '#9fb8ff', '#ffc978', '#f4a4c0', '#8fd3ff'];

export const METRIC_DEFS = {
  steps: { label: 'Steps', scale: 'magnitude', unit: '', roll: 'sum' },
  active_calories: { label: 'Active calories', scale: 'magnitude', unit: 'kcal', roll: 'sum' },
  average_hrv: { label: 'Overnight HRV', scale: 'magnitude', unit: 'ms', roll: 'avg' },
  average_heart_rate: { label: 'Sleep HR', scale: 'magnitude', unit: 'bpm', roll: 'avg' },
  lowest_heart_rate: { label: 'Lowest HR', scale: 'magnitude', unit: 'bpm', roll: 'avg' },
  average_breath: { label: 'Respiratory rate', scale: 'magnitude', unit: '/min', roll: 'avg' },
  total_sleep_hours: { label: 'Total sleep', scale: 'magnitude', unit: 'h', roll: 'avg' },
  deep_sleep_hours: { label: 'Deep sleep', scale: 'magnitude', unit: 'h', roll: 'avg' },
  rem_sleep_hours: { label: 'REM sleep', scale: 'magnitude', unit: 'h', roll: 'avg' },
  light_sleep_hours: { label: 'Light sleep', scale: 'magnitude', unit: 'h', roll: 'avg' },
  awake_hours: { label: 'Awake in bed', scale: 'magnitude', unit: 'h', roll: 'avg' },
  sleep_latency_min: { label: 'Sleep latency', scale: 'magnitude', unit: 'min', roll: 'avg' },
  sleep_efficiency: { label: 'Sleep efficiency', scale: 'score', unit: '%', roll: 'avg' },
  temperature_deviation: { label: 'Temp deviation', scale: 'magnitude', unit: '°C', roll: 'avg' },
  spo2: { label: 'SpO₂', scale: 'score', unit: '%', roll: 'avg' },
  breathing_disturbance_index: { label: 'Breathing disturbance', scale: 'magnitude', unit: '', roll: 'avg' },
  pulse_wave_velocity: { label: 'Pulse wave velocity', scale: 'magnitude', unit: 'm/s', roll: 'avg' },
  vo2_max: { label: 'VO₂ max', scale: 'magnitude', unit: '', roll: 'avg' },
  sedentary_hours: { label: 'Sedentary time', scale: 'magnitude', unit: 'h', roll: 'avg' },
  daytime_heart_rate: { label: 'Daytime HR', scale: 'magnitude', unit: 'bpm', roll: 'avg' },
  workout_duration_min: { label: 'Workout duration', scale: 'magnitude', unit: 'min', roll: 'sum' },
  blood_glucose: { label: 'Blood glucose', scale: 'magnitude', unit: '', roll: 'avg' },
};

export const DEFAULT_TS = ['average_hrv', 'lowest_heart_rate', 'total_sleep_hours', 'steps'];
export const DEFAULT_CLUSTER = ['average_hrv', 'lowest_heart_rate', 'total_sleep_hours', 'steps'];

export function metricLabel(key) {
  return METRIC_DEFS[key]?.label || key;
}

/** Predictor label; appends (t−lag) when lag > 0. */
export function laggedMetricLabel(key, lag = 0) {
  const base = metricLabel(key);
  const n = Math.max(0, Number(lag) || 0);
  return n > 0 ? `${base} (t−${n})` : base;
}

/** Outcome label; appends (t) when lag > 0 so both sides stay explicit. */
export function currentMetricLabel(key, lag = 0) {
  const base = metricLabel(key);
  const n = Math.max(0, Number(lag) || 0);
  return n > 0 ? `${base} (t)` : base;
}

export function metricColor(key, index) {
  return COLORS[index % COLORS.length];
}
