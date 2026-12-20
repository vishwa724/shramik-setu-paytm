import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  createInspectionLink,
  downloadRegisterCsv,
  generateRegister,
  listSites,
  type GeneratedRegister,
  type RegisterType,
  type SiteRow,
} from '../api/client';

const TYPES: { value: RegisterType; label: string }[] = [
  { value: 'MUSTER_ROLL', label: 'Muster roll' },
  { value: 'WAGE_REGISTER', label: 'Wage register' },
  { value: 'DEDUCTION_REGISTER', label: 'Register of deductions' },
  { value: 'OVERTIME_REGISTER', label: 'Overtime register' },
  { value: 'REGISTER_OF_WORKERS', label: 'Register of workers' },
  { value: 'ADVANCES_REGISTER', label: 'Register of advances' },
];

/**
 * Statutory registers.
 *
 * The wedge. The promise is that when an inspector asks for the muster roll,
 * it appears in thirty seconds and is correct — because it is generated from
 * the same ledger entries that determined what each worker was paid, not
 * reconstructed the weekend before.
 */
export function Registers() {
  const [params] = useSearchParams();
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [siteId, setSiteId] = useState(params.get('siteId') ?? '');
  const [type, setType] = useState<RegisterType>('MUSTER_ROLL');
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [register, setRegister] = useState<GeneratedRegister | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ token: string; expiresAt: string } | null>(null);

  useEffect(() => {
    void listSites().then((rows) => {
      setSites(rows);
      if (!siteId && rows[0]) setSiteId(rows[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Show the register straight away for the obvious default (first site,
  // muster roll, this month), and again whenever a control changes, rather
  // than opening on an empty page.
  useEffect(() => {
    if (siteId) void generate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, type, period]);

  async function generate() {
    if (!siteId) return;
    setBusy(true);
    setError(null);
    setLink(null);
    try {
      setRegister(await generateRegister(siteId, type, period));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not generate the register');
    } finally {
      setBusy(false);
    }
  }

  async function makeLink() {
    setBusy(true);
    setError(null);
    try {
      const res = await createInspectionLink(siteId, 48, [type], 'Inspection');
      setLink({ token: res.token, expiresAt: res.expiresAt });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the link');
    } finally {
      setBusy(false);
    }
  }

  const inspectUrl = link
    ? `${window.location.origin}/v1/compliance/inspect?token=${link.token}&type=${type}&period=${period}`
    : null;

  return (
    <>
      <div className="page-head">
        <h2>Statutory registers</h2>
        <p>
          Generated from the wage ledger, so they cannot disagree with what a
          worker was actually paid.
        </p>
      </div>

      {error && <div className="err-box">{error}</div>}

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row">
          <div className="field" style={{ flex: 2, minWidth: 200, marginBottom: 0 }}>
            <label>Site</label>
            <select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ flex: 2, minWidth: 180, marginBottom: 0 }}>
            <label>Register</label>
            <select value={type} onChange={(e) => setType(e.target.value as RegisterType)}>
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ flex: 1, minWidth: 130, marginBottom: 0 }}>
            <label>Month</label>
            <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </div>
          <button className="primary" onClick={() => void generate()} disabled={busy || !siteId}>
            {busy ? 'Working…' : 'Generate'}
          </button>
        </div>
      </div>

      {register && (
        <>
          <div className="card" style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
              <div>
                <h3>{TYPES.find((t) => t.value === register.header.type)?.label}</h3>
                <div className="sub">
                  {register.header.employerName} · {register.header.siteName},{' '}
                  {register.header.district} · {register.header.period} ·{' '}
                  {register.header.rowCount} entries
                </div>
                <div style={{ marginTop: 10, fontSize: 12.5 }}>
                  <strong>Statutory basis</strong>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18, color: 'var(--muted)' }}>
                    {register.header.statutoryBasis.map((b, i) => <li key={i}>{b}</li>)}
                  </ul>
                </div>
                {/* The hash is what lets a copy produced months later be
                    checked against what was shown on the day. */}
                <div className="mono muted" style={{ marginTop: 10 }}>
                  hash {register.header.contentHash}
                </div>
              </div>
              <div style={{ display: 'grid', gap: 7, alignContent: 'start' }}>
                <button className="sm" onClick={() => void downloadRegisterCsv(siteId, type, period)}>
                  Download CSV
                </button>
                <button className="sm" onClick={() => void makeLink()} disabled={busy}>
                  Create inspector link
                </button>
              </div>
            </div>

            {register.header.warnings.length > 0 && (
              <div className="warn-box" style={{ marginTop: 14, marginBottom: 0 }}>
                <strong>Before filing</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {register.header.warnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              </div>
            )}

            {inspectUrl && (
              <div className="card" style={{ marginTop: 14, background: 'var(--tint)' }}>
                <strong>Inspector link</strong>
                <div className="muted" style={{ fontSize: 12.5, margin: '4px 0 8px' }}>
                  Read-only, this site and register only, expires{' '}
                  {new Date(link!.expiresAt).toLocaleString()}. Shown once — copy it now.
                </div>
                <div className="mono" style={{ background: '#fff', padding: 9, borderRadius: 6 }}>
                  {inspectUrl}
                </div>
                <button
                  className="sm"
                  style={{ marginTop: 8 }}
                  onClick={() => void navigator.clipboard.writeText(inspectUrl)}
                >
                  Copy link
                </button>
              </div>
            )}
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>{register.columns.map((c) => <th key={c.key}>{c.label}</th>)}</tr>
              </thead>
              <tbody>
                {register.rows.map((row, i) => (
                  <tr key={i}>
                    {register.columns.map((c) => {
                      const v = row[c.key];
                      // Non-compliance is the thing an inspection looks for, so
                      // it is coloured rather than left to be spotted.
                      const bad = c.key === 'minimumWageCompliant' && v === 'NO';
                      return (
                        <td
                          key={c.key}
                          style={bad ? { color: 'var(--red)', fontWeight: 600 } : undefined}
                        >
                          {String(v ?? '')}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {register.rows.length === 0 && (
              <div className="card empty">No entries for this period.</div>
            )}
          </div>
        </>
      )}
    </>
  );
}
