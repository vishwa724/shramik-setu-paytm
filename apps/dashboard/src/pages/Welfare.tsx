import { useEffect, useState } from 'react';
import {
  beneficiaries,
  listSites,
  type BeneficiaryList,
  type SiteRow,
} from '../api/client';

/**
 * Welfare board beneficiaries.
 *
 * The problem this answers is not "who worked here" but "who can a board
 * actually pay". Boards hold large cess balances collected from construction
 * for this population and cannot disburse them, because a board cannot pay a
 * benefit to a worker it cannot identify.
 *
 * So the number that matters on this page is not the headcount. It is the
 * count of workers who CANNOT yet be registered, because there is no verified
 * identity to register them by. That is the work list.
 */

const rupees = (paise: number) => {
  const whole = Math.trunc(Math.abs(paise) / 100);
  const s = whole.toString();
  const grouped =
    s.length <= 3
      ? s
      : s.slice(0, s.length - 3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') +
        ',' +
        s.slice(s.length - 3);
  return `₹${paise < 0 ? '-' : ''}${grouped}.${String(Math.abs(paise) % 100).padStart(2, '0')}`;
};

const thisMonth = () => new Date().toISOString().slice(0, 7);

export function Welfare() {
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [siteId, setSiteId] = useState('');
  const [period, setPeriod] = useState(thisMonth());
  const [data, setData] = useState<BeneficiaryList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listSites()
      .then((s) => {
        setSites(s);
        const first = s[0];
        if (first) setSiteId(first.id);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load sites'));
  }, []);

  // Build the first list without being asked. There is one obvious default —
  // the first site, this month — and making somebody press a button to see it
  // is a step that buys nothing. Changing either control re-runs it.
  useEffect(() => {
    if (!siteId) return;
    setLoading(true);
    setError(null);
    void beneficiaries(siteId, period)
      .then(setData)
      .catch((e) =>
        setError(e instanceof Error ? e.message : 'Could not build the list'))
      .finally(() => setLoading(false));
  }, [siteId, period]);

  const generate = () => {
    if (!siteId) return;
    setLoading(true);
    setError(null);
    void beneficiaries(siteId, period)
      .then(setData)
      .catch((e) =>
        setError(e instanceof Error ? e.message : 'Could not build the list'))
      .finally(() => setLoading(false));
  };

  const csv = () => {
    if (!data) return;
    const head = [
      'shramik_id', 'full_name', 'date_of_birth', 'gender', 'home_district',
      'home_state', 'eshram_uan', 'identity_last_four', 'identity_verified',
      'contractor', 'trade', 'skill_grade', 'days_worked', 'earned_rupees',
    ];
    const rows = data.beneficiaries.map((b) => [
      b.shramikId, b.fullName, b.dateOfBirth, b.gender, b.homeDistrict,
      b.homeState, b.eshramUan ?? '', b.identityLastFour ?? '',
      b.identityVerified ? 'yes' : 'no', b.contractorName, b.trade ?? '',
      b.skillGrade ?? '', String(b.daysWorked), (b.earnedPaise / 100).toFixed(2),
    ]);
    const body = [head, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const url = URL.createObjectURL(new Blob([body], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `beneficiaries-${data.site.name.replace(/\W+/g, '-')}-${period}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="page-head">
        <h2>Welfare board beneficiaries</h2>
        <p>
          Who worked, and who a board could actually register. Derived from the
          attendance record — nothing here is newly collected.
        </p>
      </div>

      {error && <div className="err-box">{error}</div>}

      <div className="card" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ flex: '1 1 260px' }}>
          Site
          <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        <label style={{ flex: '0 1 160px' }}>
          Month
          <input
            type="month"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          />
        </label>
        <button className="primary" onClick={generate} disabled={!siteId || loading}>
          {loading ? 'Building…' : 'Refresh'}
        </button>
        {data && (
          <button onClick={csv}>
            Download CSV
          </button>
        )}
      </div>

      {data && (
        <>
          <div className="stat-row" style={{ marginTop: 16 }}>
            <div className="stat">
              <div className="n">{data.summary.workerCount}</div>
              <div className="l">workers</div>
            </div>
            <div className="stat">
              <div className="n">{data.summary.totalDaysWorked}</div>
              <div className="l">days worked</div>
            </div>
            <div className="stat">
              <div className="n">{rupees(data.summary.totalEarnedPaise)}</div>
              <div className="l">earned</div>
            </div>
            {/* The number a board actually acts on, and the only one worth
                colouring: workers it cannot register because there is no
                verified identity to register them by. */}
            <div
              className={
                data.summary.withoutVerifiedIdentity > 0 ? 'stat bad' : 'stat good'
              }
            >
              <div className="n">{data.summary.withoutVerifiedIdentity}</div>
              <div className="l">cannot yet be registered</div>
            </div>
          </div>

          <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>
            {data.note}
          </p>

          <div style={{ overflowX: 'auto', marginTop: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Shramik ID</th>
                  <th>Name</th>
                  <th>Home district</th>
                  <th>Contractor</th>
                  <th>Days</th>
                  <th>Earned</th>
                  <th>Identity</th>
                </tr>
              </thead>
              <tbody>
                {data.beneficiaries.map((b) => (
                  <tr key={b.shramikId}>
                    <td>{b.shramikId}</td>
                    <td>{b.fullName}</td>
                    <td>{b.homeDistrict}, {b.homeState}</td>
                    <td>{b.contractorName}</td>
                    <td>{b.daysWorked}</td>
                    <td>{rupees(b.earnedPaise)}</td>
                    <td>
                      {b.eshramUan ? (
                        <span title="eShram UAN on record">eShram</span>
                      ) : b.identityVerified ? (
                        <span title={`verified, ending ${b.identityLastFour ?? ''}`}>
                          verified
                        </span>
                      ) : (
                        <span style={{ color: 'var(--red)' }}>none — cannot register</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
