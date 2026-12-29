import { useMemo, useState } from 'react';
import { metricColor, metricLabel, partitionMetrics } from '../lib/metrics.js';

export default function MetricPicker({
  metrics,
  selected,
  onChange,
  expanded: controlledExpanded,
  onToggleExpanded,
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = controlledExpanded ?? localExpanded;
  const toggleExpanded = onToggleExpanded ?? (() => setLocalExpanded((prev) => !prev));

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const { core, extra } = useMemo(
    () => partitionMetrics(metrics, selected),
    [metrics, selected],
  );
  const visible = expanded ? metrics : core;

  return (
    <div className="metric-picker">
      <div className="metric-grid">
        {visible.map((key) => {
          const index = metrics.indexOf(key);
          return (
            <label key={key} className="metric-option">
              <input
                type="checkbox"
                checked={selectedSet.has(key)}
                onChange={() => {
                  const next = selectedSet.has(key)
                    ? selected.filter((item) => item !== key)
                    : [...selected, key];
                  onChange(next);
                }}
              />
              <span className="swatch" style={{ background: metricColor(key, index) }} aria-hidden="true" />
              <span className="metric-name">{metricLabel(key)}</span>
            </label>
          );
        })}
      </div>
      {extra.length > 0 ? (
        <button
          type="button"
          className="ghost metric-more-btn"
          aria-expanded={expanded}
          onClick={toggleExpanded}
        >
          {expanded ? 'Fewer metrics' : `More metrics (${extra.length})`}
        </button>
      ) : null}
    </div>
  );
}
