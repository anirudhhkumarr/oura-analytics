import { useMemo, useState } from 'react';
import MetricPicker from './MetricPicker.jsx';
import { currentMetricLabel, laggedMetricLabel } from '../lib/metrics.js';
import { paired } from '../lib/series.js';
import { heatColor, pearson } from '../lib/stats.js';

const NAME_COL = '__name__';

function sortArrow(sort, key) {
  if (sort?.key !== key) return '';
  return sort.dir === 'asc' ? ' ▲' : ' ▼';
}

function ariaSortFor(sort, key) {
  if (sort?.key !== key) return 'none';
  return sort.dir === 'asc' ? 'ascending' : 'descending';
}

export default function CorrelationPanel({
  rows,
  metrics,
  selected,
  onSelectedChange,
  lag,
  onPickRegression,
}) {
  const [sort, setSort] = useState(null);

  const toggleSort = (key) => {
    setSort((prev) => {
      if (!prev || prev.key !== key) {
        return { key, dir: key === NAME_COL ? 'asc' : 'desc' };
      }
      if (key === NAME_COL) {
        return prev.dir === 'asc' ? { key, dir: 'desc' } : null;
      }
      return prev.dir === 'desc' ? { key, dir: 'asc' } : null;
    });
  };

  const result = useMemo(() => {
    const cols = selected.filter((key) => metrics.includes(key));
    const rowKeys = metrics;
    if (!cols.length) {
      return { insight: 'Pick at least one column metric to compare.', matrix: null, tableRows: [], pairs: [] };
    }
    // Cell [row][col] = corr(row at t−lag, col at t): how the row affects the column.
    const matrix = rowKeys.map((rowKey) => cols.map((colKey) => {
      const points = paired(rows, rowKey, colKey, lag);
      return pearson(points.map((p) => p.x), points.map((p) => p.y));
    }));
    const pairs = [];
    const seen = new Set();
    for (let i = 0; i < rowKeys.length; i += 1) {
      for (let j = 0; j < cols.length; j += 1) {
        const x = rowKeys[i];
        const y = cols[j];
        if (lag === 0 && x === y) continue;
        const r = matrix[i][j];
        if (r == null) continue;
        if (lag === 0) {
          const pairId = x < y ? `${x}|${y}` : `${y}|${x}`;
          if (seen.has(pairId)) continue;
          seen.add(pairId);
        }
        pairs.push({ x, y, r });
      }
    }
    pairs.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
    const top = pairs[0];
    const strength = top && Math.abs(top.r) >= 0.6 ? 'strong'
      : top && Math.abs(top.r) >= 0.3 ? 'moderate'
        : 'mild';

    const tableRows = rowKeys.map((rowKey, i) => ({ rowKey, values: matrix[i] }));
    if (sort) {
      if (sort.key === NAME_COL) {
        const mult = sort.dir === 'asc' ? 1 : -1;
        tableRows.sort((a, b) => mult * laggedMetricLabel(a.rowKey, lag)
          .localeCompare(laggedMetricLabel(b.rowKey, lag)));
      } else {
        const colIdx = cols.indexOf(sort.key);
        if (colIdx !== -1) {
          const mult = sort.dir === 'asc' ? 1 : -1;
          tableRows.sort((a, b) => {
            const av = a.values[colIdx];
            const bv = b.values[colIdx];
            if (av == null && bv == null) return 0;
            if (av == null) return 1;
            if (bv == null) return -1;
            return mult * (av - bv);
          });
        }
      }
    }

    return {
      cols,
      rowKeys,
      matrix,
      tableRows,
      pairs: pairs.slice(0, 5),
      insight: top
        ? `Strongest: ${laggedMetricLabel(top.x, lag)} → ${currentMetricLabel(top.y, lag)} (${strength}, ${top.r.toFixed(2)}). Tap a cell to explore it below.`
        : 'Not enough shared days yet to compare these metrics.',
    };
  }, [rows, metrics, selected, lag, sort]);

  return (
    <section className="panel" id="corr-panel">
      <div className="panel-head">
        <div>
          <h2>Correlation{lag > 0 ? ` · −${lag}` : ''}</h2>
          <p className="hint">
            {lag > 0
              ? 'Select columns to study. Rows show earlier metrics that may affect them.'
              : 'Select columns to study. Rows show what may affect them.'}
          </p>
        </div>
      </div>
      <MetricPicker metrics={metrics} selected={selected} onChange={onSelectedChange} />
      {result.matrix ? (
        <div className="heatmap-wrap">
          <table className="heatmap">
            <thead>
              <tr>
                <th aria-sort={ariaSortFor(sort, NAME_COL)}>
                  <button
                    type="button"
                    className={`sort-btn${sort?.key === NAME_COL ? ' active' : ''}`}
                    onClick={() => toggleSort(NAME_COL)}
                  >
                    Metric{sortArrow(sort, NAME_COL)}
                  </button>
                </th>
                {result.cols.map((key) => (
                  <th key={key} aria-sort={ariaSortFor(sort, key)}>
                    <button
                      type="button"
                      className={`sort-btn${sort?.key === key ? ' active' : ''}`}
                      onClick={() => toggleSort(key)}
                    >
                      {currentMetricLabel(key, lag)}{sortArrow(sort, key)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.tableRows.map(({ rowKey, values }) => (
                <tr key={rowKey}>
                  <th>{laggedMetricLabel(rowKey, lag)}</th>
                  {result.cols.map((colKey, j) => {
                    const r = values[j];
                    return (
                      <td
                        key={colKey}
                        style={{ background: heatColor(r) }}
                        title={`${laggedMetricLabel(rowKey, lag)} → ${currentMetricLabel(colKey, lag)}`}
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
            {laggedMetricLabel(pair.x, lag)} → {currentMetricLabel(pair.y, lag)}: {pair.r.toFixed(2)} ({pair.r >= 0 ? 'move together' : 'move opposite'})
          </li>
        ))}
      </ul>
      {result.insight ? <div className="insight">{result.insight}</div> : null}
    </section>
  );
}
