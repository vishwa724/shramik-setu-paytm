import { useEffect, useState, type FormEvent } from 'react';
import {
  ASSIGNABLE_ROLES,
  createUser,
  listOrganisations,
  listUsers,
  updateUser,
  currentPrincipal,
  type AdminUser,
  type AssignableRole,
} from '../api/client';

/**
 * User administration.
 *
 * Until the endpoints behind this existed, giving somebody a login meant a
 * DBA inserting a row by hand — so no customer could be onboarded without one.
 *
 * Two things this screen refuses to offer, both because the server refuses
 * them and a control that reliably fails is worse than no control:
 *
 *   - No PLATFORM_ADMIN in the role list. It reaches every tenant and is not
 *     grantable over the API.
 *   - No delete. A user id appears on attendance marks, ledger entries and
 *     the audit log; deactivation is what people actually mean.
 */

const ROLE_LABELS: Record<string, string> = {
  SUPERVISOR: 'Supervisor',
  CONTRACTOR_ADMIN: 'Contractor admin',
  EMPLOYER_ADMIN: 'Employer admin',
  COMPLIANCE_MANAGER: 'Compliance manager',
  FIELD_AGENT: 'Field agent',
  OMBUDSMAN: 'Ombudsman',
  WORKER: 'Worker',
  PLATFORM_ADMIN: 'Platform admin',
};

const label = (role: string) => ROLE_LABELS[role] ?? role.replace(/_/g, ' ');

/** Roles that must belong to an organisation — matches the server's rule. */
const NEEDS_ORG = (role: string) => !['WORKER', 'OMBUDSMAN'].includes(role);

export function Users() {
  const [rows, setRows] = useState<AdminUser[]>([]);
  const [orgs, setOrgs] = useState<Array<{ id: string; displayName: string }>>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [q, setQ] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [adding, setAdding] = useState(false);

  const me = currentPrincipal();

  const load = () => {
    setLoading(true);
    void listUsers({ q: q || undefined, role: roleFilter || undefined, includeInactive })
      .then((r) => {
        setRows(r.items);
        setTotal(r.total);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load users'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [q, roleFilter, includeInactive]);

  useEffect(() => {
    void listOrganisations()
      .then((o) => setOrgs(o.map((x) => ({ id: x.id, displayName: x.displayName || x.legalName }))))
      .catch(() => undefined);
  }, []);

  const setActive = (user: AdminUser, isActive: boolean) => {
    setNotice(null);
    void updateUser(user.id, { isActive })
      .then(() => {
        setNotice(
          isActive
            ? `${user.fullName} can sign in again.`
            : `${user.fullName} can no longer sign in. Their records are unchanged.`,
        );
        load();
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not update the user'));
  };

  return (
    <>
      <div className="page-head">
        <h2>Users</h2>
        <p>
          Who can sign in, and as what. Everyone here is inside your own
          organisation — the server scopes this list, not the page.
        </p>
      </div>

      {error && <div className="err-box">{error}</div>}
      {notice && <div className="card" style={{ padding: 12, marginBottom: 12 }}>{notice}</div>}

      <div className="card" style={{ padding: 12, marginBottom: 16, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <label htmlFor="user-search" style={{ fontSize: 13 }}>Search</label>
        <input
          id="user-search"
          value={q}
          placeholder="Name or mobile"
          onChange={(e) => setQ(e.target.value)}
        />

        <label htmlFor="user-role" style={{ fontSize: 13 }}>Filter by role</label>
        <select id="user-role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
          <option value="">All roles</option>
          {ASSIGNABLE_ROLES.map((r) => (
            <option key={r} value={r}>{label(r)}</option>
          ))}
        </select>

        <label style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(e) => setIncludeInactive(e.target.checked)}
          />
          Show deactivated
        </label>

        <button style={{ marginLeft: 'auto' }} onClick={() => setAdding((v) => !v)}>
          {adding ? 'Cancel' : 'Add user'}
        </button>
      </div>

      {adding && (
        <AddUser
          orgs={orgs}
          onCancel={() => setAdding(false)}
          onCreated={(u) => {
            setAdding(false);
            setNotice(`${u.fullName} can now sign in with ${u.mobile}.`);
            load();
          }}
          onError={setError}
        />
      )}

      {loading ? (
        <div className="empty">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="card empty"><strong>No users match.</strong></div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Mobile</th>
                <th>Role</th>
                <th>Organisation</th>
                <th>Last signed in</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} style={{ opacity: u.isActive ? 1 : 0.55 }}>
                  <td>
                    {u.fullName}
                    {!u.isActive && <span className="badge" style={{ marginLeft: 8 }}>deactivated</span>}
                    {u.id === me?.userId && <span className="badge" style={{ marginLeft: 8 }}>you</span>}
                  </td>
                  <td>{u.mobile}</td>
                  <td>{label(u.role)}</td>
                  <td>{u.organisationName ?? '—'}</td>
                  <td>{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString('en-IN') : 'never'}</td>
                  <td style={{ textAlign: 'right' }}>
                    {/* Nobody can switch off their own account. The server
                        refuses it; hiding the control means the person never
                        discovers that by being refused. */}
                    {u.id === me?.userId ? null : u.isActive ? (
                      <button className="sm" onClick={() => setActive(u, false)}>
                        Deactivate
                      </button>
                    ) : (
                      <button className="sm" onClick={() => setActive(u, true)}>
                        Reactivate
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 10 }}>
            {rows.length} of {total} shown. Deactivated users keep every record
            they created — attendance, ledger entries and audit history are
            evidence and are never removed.
          </p>
        </div>
      )}
    </>
  );
}

function AddUser({
  orgs,
  onCancel,
  onCreated,
  onError,
}: {
  orgs: Array<{ id: string; displayName: string }>;
  onCancel: () => void;
  onCreated: (u: AdminUser) => void;
  onError: (message: string) => void;
}) {
  const [mobile, setMobile] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<AssignableRole>('SUPERVISOR');
  const [organisationId, setOrganisationId] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    void createUser({
      mobile: mobile.trim(),
      fullName: fullName.trim(),
      role,
      ...(NEEDS_ORG(role) && organisationId ? { organisationId } : {}),
    })
      .then(onCreated)
      .catch((err) => onError(err instanceof Error ? err.message : 'Could not create the user'))
      .finally(() => setBusy(false));
  };

  return (
    <form className="card" style={{ padding: 16, marginBottom: 16 }} onSubmit={submit}>
      <h3 style={{ marginTop: 0 }}>Add a user</h3>

      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <div>
          <label htmlFor="new-name">Full name</label>
          <input id="new-name" value={fullName} required minLength={2}
                 onChange={(e) => setFullName(e.target.value)} />
        </div>

        <div>
          <label htmlFor="new-mobile">Mobile</label>
          <input
            id="new-mobile"
            value={mobile}
            required
            inputMode="numeric"
            pattern="[6-9][0-9]{9}"
            placeholder="10 digits"
            onChange={(e) => setMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
          />
        </div>

        <div>
          <label htmlFor="new-role">Role</label>
          <select id="new-role" value={role}
                  onChange={(e) => setRole(e.target.value as AssignableRole)}>
            {ASSIGNABLE_ROLES.filter((r) => r !== 'WORKER').map((r) => (
              <option key={r} value={r}>{label(r)}</option>
            ))}
          </select>
        </div>

        {NEEDS_ORG(role) && (
          <div>
            <label htmlFor="new-org">Organisation</label>
            <select id="new-org" value={organisationId} required
                    onChange={(e) => setOrganisationId(e.target.value)}>
              <option value="">Choose…</option>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>{o.displayName}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      <p style={{ fontSize: 12, color: 'var(--muted)', margin: '12px 0' }}>
        A worker login is created during worker onboarding, where it can be
        linked to the worker's record — not here, because a worker account with
        nothing behind it has nothing to show.
      </p>

      <div style={{ display: 'flex', gap: 8 }}>
        <button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create user'}</button>
        <button type="button" className="sm" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
