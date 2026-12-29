import { useMemo } from 'react';
import ClusteringPanel from './components/ClusteringPanel.jsx';
import CollectionsDetails from './components/CollectionsDetails.jsx';
import CorrelationPanel from './components/CorrelationPanel.jsx';
import Header from './components/Header.jsx';
import Notice from './components/Notice.jsx';
import RegressionPanel from './components/RegressionPanel.jsx';
import ResetAlert from './components/ResetAlert.jsx';
import SummaryCards from './components/SummaryCards.jsx';
import TimeseriesPanel from './components/TimeseriesPanel.jsx';
import { useDashboard } from './hooks/useDashboard.js';
import { DEFAULT_CLUSTER, DEFAULT_TS } from './lib/metrics.js';

function resolveSelection(available, stored, fallback) {
  const source = Array.isArray(stored) ? stored : fallback;
  return source.filter((key) => available.includes(key));
}

export default function App() {
  const {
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
    load,
    connect,
    disconnect,
    connected,
    recoveryAlert,
    updateTriggerSettings,
    dismissAlertToday,
    restoreAlert,
  } = useDashboard();

  const tsSelected = useMemo(
    () => resolveSelection(metrics, ui.tsMetrics, DEFAULT_TS),
    [metrics, ui.tsMetrics],
  );
  const corrSelected = useMemo(
    () => resolveSelection(metrics, ui.corrMetrics, tsSelected.length ? tsSelected : DEFAULT_TS),
    [metrics, ui.corrMetrics, tsSelected],
  );
  const clusterSelected = useMemo(
    () => resolveSelection(metrics, ui.clusterMetrics, DEFAULT_CLUSTER),
    [metrics, ui.clusterMetrics],
  );

  const regX = metrics.includes(ui.regX) ? ui.regX
    : metrics.includes('steps') ? 'steps'
      : metrics.includes('total_sleep_hours') ? 'total_sleep_hours'
        : metrics[0];
  const regY = metrics.includes(ui.regY) ? ui.regY
    : metrics.includes('average_hrv') ? 'average_hrv'
      : metrics.includes('lowest_heart_rate') ? 'lowest_heart_rate'
        : metrics.find((key) => key !== regX) || metrics[0];

  const ready = metrics.length >= 2;

  return (
    <main>
      <Header
        days={days}
        onDaysChange={setDays}
        granularity={granularity}
        onGranularityChange={setGranularity}
        lag={lag}
        onLagChange={setLag}
        connected={connected}
        onConnect={connect}
        onDisconnect={disconnect}
        onRefresh={() => load({ force: true })}
      />
      <Notice message={notice.message} error={notice.error} />
      <SummaryCards summary={dashboard?.summary} />

      {ready ? (
        <>
          <ResetAlert
            alert={recoveryAlert}
            onDismissToday={dismissAlertToday}
            onRestoreDismiss={restoreAlert}
            onSettingsChange={updateTriggerSettings}
          />
          <TimeseriesPanel
            rows={rows}
            metrics={metrics}
            selected={tsSelected}
            onSelectedChange={(next) => persistUi({ tsMetrics: next })}
            granularity={granularity}
          />
          <CorrelationPanel
            rows={rows}
            metrics={metrics}
            selected={corrSelected}
            onSelectedChange={(next) => persistUi({ corrMetrics: next })}
            lag={lag}
            onPickRegression={(x, y) => {
              persistUi({ regX: x, regY: y });
              document.getElementById('reg-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          />
          <RegressionPanel
            rows={rows}
            metrics={metrics}
            xKey={regX}
            yKey={regY}
            onAxesChange={(x, y) => persistUi({ regX: x, regY: y })}
            lag={lag}
          />
          <ClusteringPanel
            rows={rows}
            metrics={metrics}
            selected={clusterSelected}
            onSelectedChange={(next) => persistUi({ clusterMetrics: next })}
            k={ui.clusterK || 3}
            onKChange={(next) => persistUi({ clusterK: next })}
          />
        </>
      ) : (
        <section className="panel">
          <h2>Analytics</h2>
          <p className="hint">Connect your Oura account to get started.</p>
        </section>
      )}

      <CollectionsDetails dashboard={dashboard} />
    </main>
  );
}
