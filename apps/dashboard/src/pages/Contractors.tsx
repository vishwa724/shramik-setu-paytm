import { useEffect, useState } from 'react';
import { contractorScores, type ContractorScore } from '../api/client';

/**
 * Contractor scorecard.
 *
 * The principal employer's vendor-management view, and stickier than the
 * register product itself: it turns "am I exposed?" into a ranked list of
 * which contractor is the problem.
 *
 * Every input is evidence a contractor cannot self-report — capture rate,
 * wage breaches, unreviewed anomalies, missing inductions.
 */
export function Contractors() {
  const [rows, setRows] = useState<ContractorScore[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void contractorScores()
      .then(setRows)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load scores'))
      .finally(() => setLoading(false));
  }, []);

  const colour = (score: number) =>
    score >= 80 ? 'var(--green)' : score >= 55 ? 'var(--gold)' : 'var(--red)';

  if (loading) return <div className="empty">Loading…</div>;

  return (
    <>
      <div className="page-head">
        <h2>Contractors</h2>
        <p>Last 30 days. Worst first — your exposure runs through this list.</p>
      </div>

      {error && <div className="err-box">{error}</div>}

      {rows.length === 0 ? (
        <div className="card empty">
          <strong>No contractor activity yet.</strong>
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Contractor</th>
                <th>Score</th>
                <th>Workers</th>
                <th>Attendance captured</th>
                <th>Min-wage breaches</th>
                <th>Flags unreviewed</th>
                <th>No induction</th>
                <th>Licence</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.contractorId}>
                  <td><strong>{r.contractorName}</strong></td>
                  <td style={{ minWidth: 110 }}>
                    <div style={{ color: colour(r.score), fontWeight: 600, marginBottom: 3 }}>
                      {r.score}
                    </div>
                    <div className="score-bar">
                      <div style={{ width: `${r.score}%`, background: colour(r.score) }} />
                    </div>
                  </td>
                  <td>{r.activeWorkers}</td>
                  <td>
                    {r.captureRate}%{' '}
                    <span className="muted">({r.actualMarks}/{r.expectedMarks})</span>
                  </td>
                  {/* A wage below the notified floor is the worst thing on this
                      table by an order of magnitude, and is weighted as such. */}
                  <td style={r.minWageBreaches > 0 ? { color: 'var(--red)', fontWeight: 600 } : undefined}>
                    {r.minWageBreaches}
                  </td>
                  <td style={r.unreviewedFlags > 0 ? { color: 'var(--gold)' } : undefined}>
                    {r.unreviewedFlags}
                  </td>
                  <td>{r.workersWithoutInduction}</td>
                  <td className="muted">
                    {r.licenceNumber ?? '—'}
                    {r.licenceExpiry && new Date(r.licenceExpiry) < new Date() && (
                      <span style={{ color: 'var(--red)' }}> expired</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
