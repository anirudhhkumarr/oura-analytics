export const COLORS = [
  '#74e6cb', '#9fb8ff', '#ffc978', '#f4a4c0', '#8fd3ff', '#c5f0a4',
  '#ffb38a', '#b8a6ff', '#7ddea3', '#f0d27a', '#9ad7d0', '#e8a0ff',
];

export const CLUSTER_COLORS = ['#74e6cb', '#9fb8ff', '#ffc978', '#f4a4c0', '#8fd3ff'];

export const METRIC_DEFS = {
  sleep_score: { label: 'Sleep score', scale: 'score', unit: '', roll: 'avg' },
  readiness_score: { label: 'Readiness score', scale: 'score', unit: '', roll: 'avg' },
  activity_score: { label: 'Activity score', scale: 'score', unit: '', roll: 'avg' },
  steps: { label: 'Steps', scale: 'magnitude', unit: '', roll: 'sum' },
  equivalent_walking_km: { label: 'Walking distance', scale: 'magnitude', unit: 'km', roll: 'sum' },
  active_calories: { label: 'Active calories', scale: 'magnitude', unit: 'kcal', roll: 'sum' },
  total_calories: { label: 'Total calories', scale: 'magnitude', unit: 'kcal', roll: 'sum' },
  average_hrv: { label: 'Overnight HRV', scale: 'magnitude', unit: 'ms', roll: 'avg' },
  average_heart_rate: { label: 'Sleep HR', scale: 'magnitude', unit: 'bpm', roll: 'avg' },
  lowest_heart_rate: { label: 'Lowest HR', scale: 'magnitude', unit: 'bpm', roll: 'avg' },
  average_breath: { label: 'Respiratory rate', scale: 'magnitude', unit: '/min', roll: 'avg' },
  total_sleep_hours: { label: 'Total sleep', scale: 'magnitude', unit: 'h', roll: 'avg' },
  time_in_bed_hours: { label: 'Time in bed', scale: 'magnitude', unit: 'h', roll: 'avg' },
  deep_sleep_hours: { label: 'Deep sleep', scale: 'magnitude', unit: 'h', roll: 'avg' },
  rem_sleep_hours: { label: 'REM sleep', scale: 'magnitude', unit: 'h', roll: 'avg' },
  light_sleep_hours: { label: 'Light sleep', scale: 'magnitude', unit: 'h', roll: 'avg' },
  awake_hours: { label: 'Awake in bed', scale: 'magnitude', unit: 'h', roll: 'avg' },
  sleep_latency_min: { label: 'Sleep latency', scale: 'magnitude', unit: 'min', roll: 'avg' },
  sleep_efficiency: { label: 'Sleep efficiency', scale: 'score', unit: '%', roll: 'avg' },
  restless_periods: { label: 'Restless periods', scale: 'magnitude', unit: '', roll: 'avg' },
  nap_count: { label: 'Naps', scale: 'magnitude', unit: '', roll: 'sum' },
  sleep_deep_score: { label: 'Deep sleep contributor', scale: 'score', unit: '', roll: 'avg' },
  sleep_efficiency_score: { label: 'Efficiency contributor', scale: 'score', unit: '', roll: 'avg' },
  sleep_latency_score: { label: 'Latency contributor', scale: 'score', unit: '', roll: 'avg' },
  sleep_rem_score: { label: 'REM contributor', scale: 'score', unit: '', roll: 'avg' },
  sleep_restfulness_score: { label: 'Restfulness contributor', scale: 'score', unit: '', roll: 'avg' },
  sleep_timing_score: { label: 'Timing contributor', scale: 'score', unit: '', roll: 'avg' },
  sleep_total_score: { label: 'Total sleep contributor', scale: 'score', unit: '', roll: 'avg' },
  temperature_deviation: { label: 'Temp deviation', scale: 'magnitude', unit: '°C', roll: 'avg' },
  temperature_trend: { label: 'Temp trend', scale: 'magnitude', unit: '°C', roll: 'avg' },
  hrv_balance: { label: 'HRV balance', scale: 'score', unit: '', roll: 'avg' },
  resting_heart_rate_score: { label: 'RHR contributor', scale: 'score', unit: '', roll: 'avg' },
  activity_balance: { label: 'Activity balance', scale: 'score', unit: '', roll: 'avg' },
  body_temperature_score: { label: 'Body temp contributor', scale: 'score', unit: '', roll: 'avg' },
  previous_day_activity: { label: 'Prev day activity score', scale: 'score', unit: '', roll: 'avg' },
  previous_night: { label: 'Prev night score', scale: 'score', unit: '', roll: 'avg' },
  recovery_index: { label: 'Recovery index', scale: 'score', unit: '', roll: 'avg' },
  sleep_balance: { label: 'Sleep balance', scale: 'score', unit: '', roll: 'avg' },
  activity_meet_targets: { label: 'Meet targets score', scale: 'score', unit: '', roll: 'avg' },
  activity_move_hourly: { label: 'Move hourly score', scale: 'score', unit: '', roll: 'avg' },
  activity_recovery_score: { label: 'Recovery time score', scale: 'score', unit: '', roll: 'avg' },
  activity_stay_active: { label: 'Stay active score', scale: 'score', unit: '', roll: 'avg' },
  activity_training_freq: { label: 'Training freq score', scale: 'score', unit: '', roll: 'avg' },
  activity_training_vol: { label: 'Training vol score', scale: 'score', unit: '', roll: 'avg' },
  stress_high: { label: 'High stress', scale: 'magnitude', unit: 'min', roll: 'sum' },
  recovery_high: { label: 'High recovery', scale: 'magnitude', unit: 'min', roll: 'sum' },
  spo2: { label: 'SpO₂', scale: 'score', unit: '%', roll: 'avg' },
  breathing_disturbance_index: { label: 'Breathing disturbance', scale: 'magnitude', unit: '', roll: 'avg' },
  vascular_age: { label: 'Vascular age', scale: 'magnitude', unit: 'y', roll: 'avg' },
  pulse_wave_velocity: { label: 'Pulse wave velocity', scale: 'magnitude', unit: 'm/s', roll: 'avg' },
  vo2_max: { label: 'VO₂ max', scale: 'magnitude', unit: '', roll: 'avg' },
  resilience_sleep: { label: 'Resilience (sleep)', scale: 'score', unit: '', roll: 'avg' },
  resilience_daytime: { label: 'Resilience (day)', scale: 'score', unit: '', roll: 'avg' },
  resilience_stress: { label: 'Resilience (stress)', scale: 'score', unit: '', roll: 'avg' },
  sedentary_hours: { label: 'Sedentary time', scale: 'magnitude', unit: 'h', roll: 'avg' },
  resting_hours: { label: 'Resting time', scale: 'magnitude', unit: 'h', roll: 'avg' },
  non_wear_hours: { label: 'Non-wear time', scale: 'magnitude', unit: 'h', roll: 'avg' },
  high_activity_hours: { label: 'High activity', scale: 'magnitude', unit: 'h', roll: 'avg' },
  medium_activity_hours: { label: 'Medium activity', scale: 'magnitude', unit: 'h', roll: 'avg' },
  low_activity_hours: { label: 'Low activity', scale: 'magnitude', unit: 'h', roll: 'avg' },
  inactivity_alerts: { label: 'Inactivity alerts', scale: 'magnitude', unit: '', roll: 'sum' },
  average_met: { label: 'Average MET', scale: 'magnitude', unit: '', roll: 'avg' },
  daytime_heart_rate: { label: 'Daytime HR', scale: 'magnitude', unit: 'bpm', roll: 'avg' },
  ring_battery: { label: 'Ring battery', scale: 'score', unit: '%', roll: 'avg' },
  workout_calories: { label: 'Workout calories', scale: 'magnitude', unit: 'kcal', roll: 'sum' },
  workout_distance_km: { label: 'Workout distance', scale: 'magnitude', unit: 'km', roll: 'sum' },
  workout_duration_min: { label: 'Workout duration', scale: 'magnitude', unit: 'min', roll: 'sum' },
  workout_count: { label: 'Workouts', scale: 'magnitude', unit: '', roll: 'sum' },
  session_count: { label: 'Sessions', scale: 'magnitude', unit: '', roll: 'sum' },
  tag_count: { label: 'Tags', scale: 'magnitude', unit: '', roll: 'sum' },
  rest_mode: { label: 'Rest mode', scale: 'score', unit: '', roll: 'avg' },
  blood_glucose: { label: 'Blood glucose', scale: 'magnitude', unit: '', roll: 'avg' },
};

export const DEFAULT_TS = ['average_hrv', 'lowest_heart_rate', 'total_sleep_hours', 'steps'];
export const DEFAULT_CLUSTER = ['average_hrv', 'lowest_heart_rate', 'total_sleep_hours', 'steps'];

export const NON_CORE_METRICS = new Set([
  // Device & app metadata
  'ring_battery',
  'non_wear_hours',
  'inactivity_alerts',
  'tag_count',
  'session_count',
  'rest_mode',
  'nap_count',
  // Oura computed scores & contributor sub-scores
  'sleep_score',
  'readiness_score',
  'activity_score',
  'sleep_deep_score',
  'sleep_efficiency_score',
  'sleep_latency_score',
  'sleep_rem_score',
  'sleep_restfulness_score',
  'sleep_timing_score',
  'sleep_total_score',
  'hrv_balance',
  'resting_heart_rate_score',
  'activity_balance',
  'body_temperature_score',
  'previous_day_activity',
  'previous_night',
  'recovery_index',
  'sleep_balance',
  'activity_meet_targets',
  'activity_move_hourly',
  'activity_recovery_score',
  'activity_stay_active',
  'activity_training_freq',
  'activity_training_vol',
  'resilience_sleep',
  'resilience_daytime',
  'resilience_stress',
  'vascular_age',
  // Redundant or secondary breakdowns
  'equivalent_walking_km',
  'total_calories',
  'time_in_bed_hours',
  'restless_periods',
  'temperature_trend',
  'resting_hours',
  'high_activity_hours',
  'medium_activity_hours',
  'low_activity_hours',
  'average_met',
  'workout_calories',
  'workout_distance_km',
  'workout_count',
]);

/** Split available metrics into core health metrics (plus active selections) and optional extras. */
export function partitionMetrics(available, selected = []) {
  const selectedSet = new Set(selected);
  const core = [];
  const extra = [];
  for (const key of available) {
    if (!NON_CORE_METRICS.has(key) || selectedSet.has(key)) core.push(key);
    else extra.push(key);
  }
  return { core, extra };
}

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
