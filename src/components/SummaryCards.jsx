export default function SummaryCards({ summary }) {
  const s = summary || {};
  return (
    <section className="cards">
      <div className="card"><div className="label">Overnight HRV</div><div className="value">{s.hrv != null ? `${s.hrv} ms` : '—'}</div></div>
      <div className="card"><div className="label">Lowest HR</div><div className="value">{s.rhr != null ? `${s.rhr} bpm` : '—'}</div></div>
      <div className="card"><div className="label">Total sleep</div><div className="value">{s.totalSleepHours != null ? `${s.totalSleepHours} h` : '—'}</div></div>
      <div className="card"><div className="label">Sleep efficiency</div><div className="value">{s.efficiency != null ? `${s.efficiency}%` : '—'}</div></div>
      <div className="card"><div className="label">Latest steps</div><div className="value">{s.steps?.toLocaleString?.() ?? '—'}</div></div>
      <div className="card"><div className="label">SpO₂</div><div className="value">{s.spo2 != null ? `${s.spo2}%` : '—'}</div></div>
    </section>
  );
}
