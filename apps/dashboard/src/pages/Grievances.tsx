import { useEffect, useState } from 'react';
import {
  discloseGrievance,
  listGrievances,
  updateGrievance,
  type Grievance,
  type GrievanceStatus,
} from '../api/client';

/**
 * The complaints queue.
 *
 * A compliance officer works at a desk, which is why this exists here as well
 * as on the phone. The column that matters is the last one: whether the
 * contractor the complaint is about has been shown it.
 *
 * A grievance reaches the principal employer and the ombudsman the moment it
 * is raised. The contractor sees it only when somebody here decides he should
 * answer for it — because a complaints box the accused reads first is not a
 * complaints box, it is a list of people to punish.
 */

const CATEGORY: Record<string, string> = {
  WAGE_NOT_PAID: 'Wages not paid',
  WAGE_UNDERPAID: 'Paid less than agreed',
  UNEXPLAINED_DEDUCTION: 'Money cut without explanation',
  ATTENDANCE_WRONG: 'Attendance is wrong',
  UNSAFE_CONDITIONS: 'Unsafe work',
  HARASSMENT: 'Harassment or threats',
  DOCUMENT_WITHHELD: 'Papers withheld',
  OTHER: 'Something else',
};

const STATUS: Record<string, { label: string; tone: string }> = {
  OPEN: { label: 'Open', tone: 'var(--red)' },
  ACKNOWLEDGED: { label: 'Seen', tone: 'var(--gold)' },
  IN_PROGRESS: { label: 'Being looked into', tone: 'var(--gold)' },
  RESOLVED: { label: 'Resolved', tone: 'var(--green)' },
  REJECTED: { label: 'Not upheld', tone: 'var(--muted)' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'var(--muted)' },
};

const OPEN_STATES = ['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS'];

export function Grievances() {
  const [rows, setRows] = useState<Grievance[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(true);

  const load = () => {
    setLoading(true);
    void listGrievances()
      .then((r) => setRows(r.items))
      .catch((e) =>
        setError(e instanceof Error ? e.message : 'Could not load complaints'))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not go through');
    } finally {
      setBusy(null);
    }
  };

  const disclose = (g: Grievance) =>
    act(g.id, () =>
      discloseGrievance(g.id, 'Directed to the contractor to answer'));

  const close = (g: Grievance, status: GrievanceStatus) => {
    // The server refuses a closing status without a reason, and it is right
    // to: "resolved" with no words is how a backlog gets cleared without
    // anything being fixed. Ask here rather than let the request fail.
    const note = window.prompt(
      status === 'RESOLVED'
        ? 'What was done? The worker can be told this.'
        : 'Why is this not upheld? The worker can be told this.',
    );
    if (note === null) return;
    if (!note.trim()) {
      setError('A reason is required — the worker is entitled to be told one.');
      return;
    }
    return act(g.id, () => updateGrievance(g.id, { status, note: note.trim() }));
  };

  const shown = onlyOpen ? rows.filter((r) => OPEN_STATES.includes(r.status)) : rows;

  if (loading) return <div className="empty">Loading…</div>;

  return (
    <>
      <div className="page-head">
        <h2>Complaints</h2>
        <p>
          Raised by workers. A complaint is not shown to the contractor it
          concerns until you decide he should answer it.
        </p>
      </div>

      {error && <div className="err-box">{error}</div>}

      <label
        style={{
          display: 'flex', alignItems: 'center', gap: 8,
          margin: '0 0 12px', width: 'fit-content', cursor: 'pointer',
        }}
      >
        <input
          type="checkbox"
          checked={onlyOpen}
          onChange={(e) => setOnlyOpen(e.target.checked)}
          style={{ width: 'auto' }}
        />
        Show only what is still open
      </label>

      {shown.length === 0 ? (
        <div className="card empty">
          <strong>{onlyOpen ? 'Nothing open.' : 'No complaints raised.'}</strong>
        </div>
      ) : (
        shown.map((g) => (
          <div className="card" key={g.id} style={{ marginBottom: 12 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 16,
                alignItems: 'baseline',
              }}
            >
              <div>
                <strong>{CATEGORY[g.category] ?? g.category}</strong>
                <div className="muted" style={{ fontSize: 13 }}>
                  {g.reference} · {g.workerName} ({g.shramikId})
                  {g.siteName ? ` · ${g.siteName}` : ''}
                  {g.contractorName ? ` · ${g.contractorName}` : ''}
                </div>
              </div>
              <span style={{ color: STATUS[g.status]?.tone, fontWeight: 600 }}>
                {STATUS[g.status]?.label ?? g.status}
              </span>
            </div>

            {g.description && <p style={{ marginTop: 10 }}>{g.description}</p>}
            {g.hasAudio && (
              <p className="muted" style={{ fontSize: 13 }}>
                Includes a voice recording. Fetching it is a separate, separately
                audited request.
              </p>
            )}

            <div
              className="muted"
              style={{ fontSize: 13, marginTop: 10, display: 'flex', gap: 8 }}
            >
              <span>{g.disclosedToContractor ? '👁' : '🔒'}</span>
              <span>
                {g.disclosedToContractor
                  ? 'The contractor has been asked to answer this.'
                  : 'Not shown to the contractor.'}
              </span>
            </div>

            {OPEN_STATES.includes(g.status) && (
              <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                {!g.disclosedToContractor && (
                  <button
                    className="primary"
                    disabled={busy === g.id}
                    onClick={() => void disclose(g)}
                  >
                    Ask the contractor to answer
                  </button>
                )}
                <button
                  className="good"
                  disabled={busy === g.id}
                  onClick={() => void close(g, 'RESOLVED')}
                >
                  Resolve, with a reason
                </button>
                <button disabled={busy === g.id} onClick={() => void close(g, 'REJECTED')}>
                  Not upheld
                </button>
              </div>
            )}
          </div>
        ))
      )}
    </>
  );
}
