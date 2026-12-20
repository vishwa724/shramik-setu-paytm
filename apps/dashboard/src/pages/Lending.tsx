import { useCallback, useEffect, useState } from 'react';
import {
  attendanceRisk,
  lendingBook,
  scoreAttendance,
  simulatePayday,
  type AttendanceRisk,
  type AttendanceRiskRow,
  type LendingBook,
  type LendingMetric,
} from '../api/client';

/**
 * Lending (prototype; the lender, its money and Autopay are MOCK).
 *
 * Two views with different audiences, kept apart on purpose:
 *  - The lender's book shows only workers whose CREDIT consent is in force,
 *    and only what the consent notice names: work days and earnings, by
 *    Shramik ID. No names, no sites, no phone numbers.
 *  - Attendance risk is the platform's own check on the muster, with names,
 *    for the review queue. It is never sent to the lender; what the lender
 *    sees of it is only that flagged days are left out of the advance base.
 */

const inr = (r: number) => '₹' + r.toLocaleString('en-IN');
const pct = (x: number | null, digits = 1) => (x === null ? '—' : `${(x * 100).toFixed(digits)}%`);

const STATUS: Record<LendingMetric['status'], { label: string; cls: string }> = {
  NO_DATA: { label: 'No advances due yet', cls: '' },
  ON_TARGET: { label: 'On target', cls: 'good' },
  WATCH: { label: 'Below target, above kill line', cls: 'warn' },
  STOP: { label: 'Below kill line: stop new advances', cls: 'bad' },
};

/** Plain words for the features that made a mark stand out. */
function why(f: Record<string, number>): string[] {
  const out: string[] = [];
  const m = Math.round(f['minutes_after_gate'] ?? 0);
  if (m >= 120) out.push(`marked ${Math.floor(m / 60)} h ${m % 60} min after the gate opened`);
  const s = f['sync_delay_hours'] ?? 0;
  if (s >= 12) out.push(`synced ${Math.round(s)} h after capture`);
  const d = f['days_since_enrolment'] ?? 0;
  if (d <= 14) out.push(`on site ${d} day${d === 1 ? '' : 's'}`);
  const dev = f['marks_same_device'] ?? 0;
  if (dev < 10 || dev > 70) out.push(`${dev} marks on that phone that day`);
  const fence = Math.round(f['metres_outside_fence'] ?? 0);
  if (fence > 0) out.push(`${fence.toLocaleString('en-IN')} m outside the fence`);
  if ((f['liveness_failed'] ?? 0) > 0) out.push('liveness check failed');
  return out;
}

function ScoreBar({ score }: { score: number }) {
  const colour = score >= 0.8 ? 'var(--red)' : score >= 0.5 ? 'var(--gold)' : 'var(--green)';
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div className="score-bar" style={{ width: 80 }}>
        <div style={{ width: `${Math.round(score * 100)}%`, background: colour }} />
      </div>
      <span>{score.toFixed(2)}</span>
    </div>
  );
}

export function Lending() {
  const [book, setBook] = useState<LendingBook | null>(null);
  const [risk, setRisk] = useState<AttendanceRisk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'score' | 'payday' | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [b, r] = await Promise.all([lendingBook(), attendanceRisk()]);
      setBook(b);
      setRisk(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the lending view');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runModel = async () => {
    setBusy('score');
    setNote(null);
    try {
      const r = await scoreAttendance();
      setNote(
        `Anomaly model scored ${r.scored} marks: ${r.flagged} at or above ${r.threshold} ` +
          `(${r.newlyFlagged} newly sent to review). Their wages are out of the advance base until a reviewer clears them.`,
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The anomaly model did not run');
    } finally {
      setBusy(null);
    }
  };

  const payday = async () => {
    if (!window.confirm('Run a MOCK payday? Wages are paid and Autopay collects every disbursed advance. This moves the demo date forward.')) return;
    setBusy('payday');
    setNote(null);
    try {
      const r = await simulatePayday();
      const repaid = r.results.filter((x) => x.result === 'REPAID').length;
      await load();
      setNote(
        `MOCK payday: ${r.processed} advance${r.processed === 1 ? '' : 's'} collected, ${repaid} repaid by Autopay. ` +
          'Wages for the period are now paid, so the demo date has moved past payday and the book shows the next wage period.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Payday did not run');
    } finally {
      setBusy(null);
    }
  };

  const m = book?.metric;
  const status = m ? STATUS[m.status] : null;

  return (
    <div>
      <div className="page-head">
        <h2>Lending</h2>
        <p>Earned-wage advances through a lender, against wages the ledger shows as earned and unpaid.</p>
      </div>

      <div className="warn-box">
        <strong>MOCK.</strong> {book?.lender ?? 'The lender'}, its money, KYC and UPI Autopay are sandboxes.
        The ledger, attendance, consent and both models are real; the models are trained on synthetic data.
      </div>

      {error && <div className="err-box">{error}</div>}
      {note && <div className="card" style={{ marginBottom: 14, fontSize: 13 }}>{note}</div>}

      {m && status && (
        <div className="card" style={{ marginBottom: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h3>Repaid within 3 days of payday</h3>
              <div className="sub">
                Computed from ledger postings and Autopay events up to {m.reportDate}; never stored.
                Target {pct(m.target, 0)}, kill line {pct(m.killLine, 0)}.
              </div>
            </div>
            <button className="primary" onClick={() => void payday()} disabled={busy !== null}>
              {busy === 'payday' ? 'Running payday…' : 'Simulate payday (MOCK)'}
            </button>
          </div>
          <div className="stat-row">
            <div className={`stat ${status.cls}`}>
              <div className="n" data-testid="on-time-rate">{pct(m.onTimeRate)}</div>
              <div className="l">{status.label}</div>
            </div>
            <div className="stat">
              <div className="n">{m.advancesDisbursed}</div>
              <div className="l">advances disbursed</div>
            </div>
            <div className="stat">
              <div className="n">{inr(m.disbursedRupees)}</div>
              <div className="l">disbursed</div>
            </div>
            <div className="stat">
              <div className="n">{m.repaidWithin3Days} / {m.advancesDue}</div>
              <div className="l">due and repaid on time</div>
            </div>
            <div className="stat">
              <div className="n">{m.open}</div>
              <div className="l">open</div>
            </div>
          </div>
        </div>
      )}

      {book && (
        <section style={{ marginBottom: 26 }}>
          <h3 style={{ marginBottom: 4 }}>Lender's book (platform view): wage period {book.wagePeriod}, as of {book.asOf}</h3>
          <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
            Shared with the lender: {book.shared}. No names, sites or phone numbers. The limit is the model's,
            never above half the eligible wages.
          </p>
          {book.workers.length === 0 ? (
            <div className="empty">No worker has agreed to share their record with the lender yet.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Shramik ID</th>
                  <th>Days worked</th>
                  <th>Earned</th>
                  <th>Under review</th>
                  <th>Eligible</th>
                  <th>50% ceiling</th>
                  <th>Model limit</th>
                  <th>P(on time)</th>
                  <th>Reasons</th>
                  <th>Advance</th>
                </tr>
              </thead>
              <tbody>
                {book.workers.map((w) => (
                  <tr key={w.shramikId}>
                    <td className="mono" style={{ whiteSpace: 'nowrap', wordBreak: 'normal' }}>{w.shramikId}</td>
                    <td>
                      {w.daysWorked}
                      {w.daysUnderReview > 0 && <span className="muted"> ({w.daysUnderReview} in review)</span>}
                    </td>
                    <td>{inr(w.earnedRupees)}</td>
                    <td>{w.underReviewRupees > 0 ? <span className="flag">{inr(w.underReviewRupees)}</span> : '—'}</td>
                    <td>{inr(w.eligibleRupees)}</td>
                    <td>{inr(w.policyCeilingRupees)}</td>
                    <td>
                      <strong>{w.decision === 'OFFER' ? inr(w.limitRupees) : 'Declined'}</strong>
                    </td>
                    <td>{pct(w.pOnTime, 0)}</td>
                    <td style={{ fontSize: 12, minWidth: 240 }}>{w.reasons.map((r) => r.en).join('; ')}</td>
                    <td style={{ fontSize: 12, minWidth: 190 }}>
                      {w.advance
                        ? `${w.advance.status}: ${inr(w.advance.amountRupees)}, repay ${inr(w.advance.repayRupees)} by ${w.advance.dueDate}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {risk && (
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h3 style={{ marginBottom: 4 }}>Attendance risk (platform only, never shared with the lender)</h3>
              <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                An isolation-forest model scores every mark against how a real gang's day looks. A mark scoring 0.8 or more
                goes to the review queue, and its wages leave the advance base until a reviewer marks it legitimate.
                {risk.scoredAt ? ` Last run ${new Date(risk.scoredAt).toLocaleString('en-IN')}.` : ' Not run yet this period.'}
              </p>
            </div>
            <button className="primary" onClick={() => void runModel()} disabled={busy !== null}>
              {busy === 'score' ? 'Scoring…' : 'Run anomaly model'}
            </button>
          </div>
          {risk.workers.length === 0 ? (
            <div className="empty">No marks scored yet. Run the model to score this wage period's attendance.</div>
          ) : (
            <table style={{ marginTop: 10 }}>
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Site</th>
                  <th>Marks</th>
                  <th>Highest score</th>
                  <th>Flagged by model</th>
                  <th>Flagged by rules</th>
                  <th>Why the top mark stands out</th>
                </tr>
              </thead>
              <tbody>
                {risk.workers.map((w: AttendanceRiskRow) => (
                  <tr key={w.shramikId}>
                    <td>
                      {w.name}
                      <div className="mono muted" style={{ whiteSpace: 'nowrap', wordBreak: 'normal' }}>{w.shramikId}</div>
                    </td>
                    <td style={{ fontSize: 12 }}>{w.site}</td>
                    <td>{w.marks}</td>
                    <td><ScoreBar score={w.maxScore} /></td>
                    <td>{w.modelFlagged}</td>
                    <td>{w.ruleFlagged === 0 && w.modelFlagged > 0 ? <span className="flag">0: rules missed it</span> : w.ruleFlagged}</td>
                    <td style={{ fontSize: 12, minWidth: 240 }}>{why(w.topFeatures).join('; ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
