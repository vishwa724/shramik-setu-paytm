import { useEffect, useState } from 'react';
import {
  listFlagged,
  reviewFlag,
  type FlaggedAttendance,
  type ReviewOutcome,
} from '../api/client';

/**
 * The anomaly review queue.
 *
 * This is the compliance manager's actual daily work, and the screen that
 * makes the platform's fraud-detection claim real. A flag nobody looks at is
 * worse than no flag: it lets everyone believe ghost workers are being caught
 * while nothing is being caught.
 *
 * Two things the screen is careful about:
 *
 *   - **A flag is not an accusation.** Most out-of-geofence marks are a worker
 *     legitimately sent elsewhere. The wording, the ordering of the buttons and
 *     the plain-language explanations all assume innocence first, because the
 *     opposite framing turns a review queue into a punishment queue.
 *
 *   - **Reviewing never changes the wage.** The worker was paid when the mark
 *     was accepted. A correction is a reversing ledger entry, made deliberately
 *     elsewhere — not a side effect of clicking a button here.
 */
export function Flagged({ siteId }: { siteId?: string }) {
  const [items, setItems] = useState<FlaggedAttendance[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [includeReviewed, setIncludeReviewed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [note, setNote] = useState('');

  async function load() {
    setLoading(true);
    try {
      const res = await listFlagged({ siteId, includeReviewed, limit: 200 });
      setItems(res.items);
      setTotal(res.unreviewedTotal);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the review queue');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, includeReviewed]);

  async function submit(item: FlaggedAttendance, outcome: ReviewOutcome) {
    // An escalation without a reason is unusable by whoever receives it, so
    // the note is collected first rather than rejected by the server.
    if (outcome === 'SUSPECTED_FRAUD' && !note.trim()) {
      setNoteFor(item.id);
      return;
    }
    setBusy(item.id);
    try {
      await reviewFlag(item.id, item.workDate, outcome, note || undefined);
      setNote('');
      setNoteFor(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not record the review');
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="page-head">
        <h2>Flagged attendance</h2>
        <p>
          {total === 0
            ? 'Nothing waiting for review.'
            : `${total} ${total === 1 ? 'entry' : 'entries'} waiting for review.`}{' '}
          A flag is a question, not an accusation — most are explained by a
          worker being sent elsewhere.
        </p>
      </div>

      {error && <div className="err-box">{error}</div>}

      <div className="row" style={{ marginBottom: 14 }}>
        <label style={{ display: 'flex', gap: 7, alignItems: 'center', margin: 0 }}>
          <input
            type="checkbox"
            checked={includeReviewed}
            onChange={(e) => setIncludeReviewed(e.target.checked)}
            style={{ width: 'auto' }}
          />
          Show entries already reviewed
        </label>
        <button className="sm" onClick={() => void load()} disabled={loading}>
          Refresh
        </button>
      </div>

      {loading ? (
        <div className="empty">Loading…</div>
      ) : items.length === 0 ? (
        <div className="card empty">
          <strong>Nothing to review.</strong>
          <div style={{ marginTop: 6 }}>
            Either attendance is clean, or nothing has been marked yet.
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {items.map((item) => (
            <div className="card" key={item.id}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 16,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ flex: 1, minWidth: 260 }}>
                  <h3>
                    {item.workerName}{' '}
                    <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>
                      {item.shramikId}
                    </span>
                  </h3>
                  <div className="sub">
                    {item.contractorName} · {item.siteName} · {item.workDate} ·{' '}
                    {item.status} · {item.hoursWorked}h · {item.accruedDisplay}
                  </div>

                  <div style={{ marginTop: 10 }}>
                    {item.anomalyFlags.map((f) => (
                      <span className="flag" key={f}>
                        {f.replace(/_/g, ' ').toLowerCase()}
                      </span>
                    ))}
                  </div>

                  <ul style={{ margin: '8px 0 0', paddingLeft: 18, color: 'var(--muted)' }}>
                    {item.explanations.map((e, i) => (
                      <li key={i} style={{ marginBottom: 3 }}>
                        {e}
                      </li>
                    ))}
                  </ul>

                  {/* The worker's own answer is the strongest signal available
                      and belongs beside the machine's suspicion. */}
                  {item.workerConfirmed === false && (
                    <div className="err-box" style={{ marginTop: 10, marginBottom: 0 }}>
                      <strong>The worker disputes this record.</strong> Treat this
                      as the strongest signal on the card.
                    </div>
                  )}
                  {item.workerConfirmed === true && (
                    <div style={{ marginTop: 8, color: 'var(--green)' }}>
                      The worker confirmed this record.
                    </div>
                  )}

                  {item.geoAccuracyM !== null && item.geoAccuracyM > 100 && (
                    <div className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>
                      GPS accuracy was {Math.round(item.geoAccuracyM)} m, so the
                      location check here is unreliable.
                    </div>
                  )}
                </div>

                <div style={{ minWidth: 210 }}>
                  {item.reviewedAt ? (
                    <div className="muted">
                      Reviewed · <strong>{item.reviewOutcome?.replace(/_/g, ' ').toLowerCase()}</strong>
                    </div>
                  ) : (
                    <>
                      {noteFor === item.id && (
                        <div className="field">
                          <label>Why is this suspected fraud?</label>
                          <textarea
                            rows={3}
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder="What did you find?"
                          />
                        </div>
                      )}
                      <div style={{ display: 'grid', gap: 6 }}>
                        {/* Innocent explanation first: it is the common case,
                            and putting fraud first primes the reviewer. */}
                        <button
                          className="good sm"
                          disabled={busy === item.id}
                          onClick={() => void submit(item, 'LEGITIMATE')}
                        >
                          Explained — no problem
                        </button>
                        <button
                          className="sm"
                          disabled={busy === item.id}
                          onClick={() => void submit(item, 'UNRESOLVED')}
                        >
                          Still unclear
                        </button>
                        <button
                          className="bad sm"
                          disabled={busy === item.id}
                          onClick={() => void submit(item, 'SUSPECTED_FRAUD')}
                        >
                          Escalate as suspected fraud
                        </button>
                      </div>
                      <div className="muted" style={{ marginTop: 8, fontSize: 12 }}>
                        Reviewing does not change the worker's wage. That is
                        settled by the ledger.
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
