import { useMemo, useState } from 'react';
import MetricPicker from './MetricPicker.jsx';
import { currentMetricLabel, laggedMetricLabel, partitionMetrics } from '../lib/metrics.js';
import { paired } from '../lib/series.js';
import { heatColor, pearson } from '../lib/stats.js';

const MIN_CORR_DAYS = 10;

export default function CorrelationPanel({
  rows,
  metrics,
  selected,
  onSelectedChange,
  lag,
  onPickRegression,
}) {
  const [showAll, setShowAll] = useState(false);

  const visibleRows = useMemo(() => {
    if (showAll) return metrics;
    return partitionMetrics(metrics, selected).core;
  }, [metrics, selected, showAll]);

  const result = useMemo(() => {
    const cols = selected.filter((key) => metrics.includes(key));
    const rowKeys = visibleRows;
    if (!cols.length) {
      return { insight: 'Pick at least one column metric to compare.', matrix: null, pairs: [] };
    }
    // Cell [row][col] = corr(row at t−lag, col at t): how the row affects the column.
    const matrix = rowKeys.map((rowKey) => cols.map((colKey) => {
      const points = paired(rows, rowKey, colKey, lag);
      if (points.length < MIN_CORR_DAYS) return { r: null, n: points.length };
      return {
        r: pearson(points.map((p) => p.x), points.map((p) => p.y)),
        n: points.length,
      };
    }));
    const pairs = [];
    const seen = new Set();
    for (let i = 0; i < rowKeys.length; i += 1) {
      for (let j = 0; j < cols.length; j += 1) {
        const x = rowKeys[i];
        const y = cols[j];
        if (lag === 0 && x === y) continue;
        const { r, n } = matrix[i][j];
        if (r == null) continue;
        if (lag === 0) {
          const pairId = x < y ? `${x}|${y}` : `${y}|${x}`;
          if (seen.has(pairId)) continue;
          seen.add(pairId);
        }
        pairs.push({ x, y, r, n });
      }
    }
    // Rank by correlation magnitude weighted by sqrt(n) so tiny-sample flukes don't dominate.
    pairs.sort((a, b) => (Math.abs(b.r) * Math.sqrt(b.n)) - (Math.abs(a.r) * Math.sqrt(a.n)));
    const top = pairs[0];
    const arrow = lag > 0 ? '→' : '↔';
    const strength = top && Math.abs(top.r) >= 0.6 ? 'strong'
      : top && Math.abs(top.r) >= 0.3 ? 'moderate'
        : 'mild';
    return {
      cols,
      rowKeys,
      matrix,
      pairs: pairs.slice(0, 5),
      insight: top
        ? `Strongest: ${laggedMetricLabel(top.x, lag)} ${arrow} ${currentMetricLabel(top.y, lag)} (${strength}, ${top.r.toFixed(2)}, ${top.n}d). Tap a cell to explore it below.`
        : `Need at least ${MIN_CORR_DAYS} shared days to compare these metrics.`,
    };
  }, [rows, metrics, visibleRows, selected, lag]);

  const arrow = lag > 0 ? '→' : '↔';

  return (
    <section className="panel" id="corr-panel">
      <div className="panel-head">
        <div>
          <h2>Correlation{lag > 0 ? ` · −${lag}` : ''}</h2>
          <p className="hint">
            {lag > 0
              ? 'Select columns to study. Rows show earlier metrics that may affect them.'
              : 'Select columns to study. Rows show what may move with them.'}
          </p>
        </div>
      </div>
      <MetricPicker
        metrics={metrics}
        selected={selected}
        onChange={onSelectedChange}
        expanded={showAll}
        onToggleExpanded={() => setShowAll((prev) => !prev)}
      />
      {result.matrix ? (
        <div className="heatmap-wrap">
          <table className="heatmap">
            <thead>
              <tr>
                <th />
                {result.cols.map((key) => (
                  <th key={key}>{currentMetricLabel(key, lag)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rowKeys.map((rowKey, i) => (
                <tr key={rowKey}>
                  <th>{laggedMetricLabel(rowKey, lag)}</th>
                  {result.cols.map((colKey, j) => {
                    const { r, n } = result.matrix[i][j];
                    return (
                      <td
                        key={colKey}
                        style={{ background: heatColor(r) }}
                        title={`${laggedMetricLabel(rowKey, lag)} ${arrow} ${currentMetricLabel(colKey, lag)} (${n}d)`}
                        onClick={() => onPickRegression(rowKey, colKey)}
                      >
                        {r == null ? '—' : r.toFixed(2)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <ul className="pairs">
        {result.pairs.map((pair) => (
          <li key={`${pair.x}-${pair.y}`}>
            {laggedMetricLabel(pair.x, lag)} {arrow} {currentMetricLabel(pair.y, lag)}: {pair.r.toFixed(2)} ({pair.r >= 0 ? 'move together' : 'move opposite'}, {pair.n}d)
          </li>
        ))}
      </ul>
      {result.insight ? <div className="insight">{result.insight}</div> : null}
    </section>
  );
}
