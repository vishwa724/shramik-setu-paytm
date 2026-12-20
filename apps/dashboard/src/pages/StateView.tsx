import { useEffect, useState } from 'react';
import {
  jurisdictionCorridor,
  jurisdictionOverview,
  type JurisdictionCorridor,
  type JurisdictionOverview,
} from '../api/client';

/**
 * What a state labour department sees: one state, in aggregate.
 *
 * A destination state (where the sites are) sees the work done inside its
 * borders, whoever the employer. A source state (where the workers come from)
 * sees its own people, wherever they are working: the question it has never
 * been able to answer. Neither sees a name here; naming a worker needs a
 * recorded lawful basis, which is a separate, logged step on the server.
 */

const STATE_NAMES: Record<string, string> = {
  DL: 'Delhi', UP: 'Uttar Pradesh', BR: 'Bihar', HR: 'Haryana', MH: 'Maharashtra',
  KA: 'Karnataka', TN: 'Tamil Nadu', TS: 'Telangana', GJ: 'Gujarat', RJ: 'Rajasthan',
  WB: 'West Bengal', OR: 'Odisha', JH: 'Jharkhand', MP: 'Madhya Pradesh',
  PB: 'Punjab', AP: 'Andhra Pradesh',
};
const stateName = (c: string) => STATE_NAMES[c] ?? c;

const inr = (n: number) => n.toLocaleString('en-IN');
const rupees = (paise: number) => `₹${inr(Math.round(paise / 100))}`;
const day = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function StateView() {
  const [overview, setOverview] = useState<JurisdictionOverview | null>(null);
  const [corridor, setCorridor] = useState<JurisdictionCorridor | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([jurisdictionOverview(), jurisdictionCorridor()])
      .then(([o, c]) => {
        setOverview(o);
        setCorridor(c);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the state view'));
  }, []);

  if (error) return <div className="err-box">{error}</div>;
  if (!overview || !corridor) return <p className="muted">Loading…</p>;

  const source = overview.role === 'SOURCE';
  const name = stateName(overview.jurisdiction);
  const legs = [...corridor.legs].sort((a, b) => b.workers - a.workers);

  return (
    <div>
      <div className="page-head">
        <h2>{name}: {source ? 'our workers, wherever they work' : 'work done in this state'}</h2>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        {source ? 'Source-state labour department' : 'Destination-state labour department'} ·{' '}
        {day(overview.period.from)} to {day(overview.period.to)} · aggregate only
      </p>

      <div className="card">
        <div className="stat-row">
          <div className="stat"><div className="n">{inr(overview.workers)}</div><div className="l">workers</div></div>
          <div className="stat"><div className="n">{inr(overview.sites)}</div><div className="l">sites</div></div>
          <div className="stat"><div className="n">{inr(overview.contractors)}</div><div className="l">contractors</div></div>
          <div className="stat"><div className="n">{inr(overview.daysWorked)}</div><div className="l">days worked</div></div>
          <div className="stat"><div className="n">{inr(Math.round(overview.hoursWorked))}</div><div className="l">hours worked</div></div>
          <div className="stat" style={{ flex: "2 1 150px" }}><div className="n">{rupees(overview.wagesAccruedPaise)}</div><div className="l">wages earned</div></div>
        </div>
        <p className="muted" style={{ fontSize: 13, marginTop: 12, marginBottom: 0 }}>{overview.note}</p>
      </div>

      <h3 style={{ marginTop: 24 }}>
        {source ? `Where ${name}'s workers are working` : `Where the workers in ${name} come from`}
      </h3>
      {legs.length === 0 ? (
        <p className="muted">No recorded work in this period.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{source ? 'Working in (state)' : 'Home state'}</th>
              <th>{source ? 'District of work' : 'Home district'}</th>
              <th style={{ textAlign: 'right' }}>Workers</th>
              <th style={{ textAlign: 'right' }}>Days worked</th>
            </tr>
          </thead>
          <tbody>
            {legs.map((l) => (
              <tr key={`${l.state}-${l.district}`}>
                <td>{stateName(l.state)}</td>
                <td>{l.district}</td>
                <td style={{ textAlign: 'right' }}>{inr(l.workers)}</td>
                <td style={{ textAlign: 'right' }}>{inr(l.daysWorked)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>
        No worker is named on this page. Naming one needs a recorded lawful basis, and every such
        lookup is logged.
      </p>
    </div>
  );
}
