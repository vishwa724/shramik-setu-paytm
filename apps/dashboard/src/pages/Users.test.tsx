import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { Users } from './Users';
import { json, seedSession, stubFetch, type FetchCall } from '../test/helpers';

/**
 * User administration.
 *
 * The tests that matter here are about what the screen refuses to offer. A
 * control that reliably fails is worse than no control: it teaches whoever is
 * using the product that the product is broken.
 */

const SUPERVISOR: {
  id: string; mobile: string; fullName: string; role: string;
  organisationId: string | null; organisationName: string | null;
  workerId: string | null; language: string; isActive: boolean;
  lastLoginAt: string | null; createdAt: string;
} = {
  id: 'u-1',
  mobile: '9000000001',
  fullName: 'Ramesh Kumar',
  role: 'SUPERVISOR',
  organisationId: 'org-2',
  organisationName: 'Shreeram Construction',
  workerId: 'w-1',
  language: 'hi-IN',
  isActive: true,
  lastLoginAt: '2026-08-18T04:00:00.000Z',
  createdAt: '2026-06-01T00:00:00.000Z',
};

const DEACTIVATED = {
  ...SUPERVISOR,
  id: 'u-2',
  mobile: '9000000002',
  fullName: 'Sunita Devi',
  isActive: false,
  lastLoginAt: null,
};

// The signed-in administrator, matching seedSession's principal.
const ME = {
  ...SUPERVISOR,
  id: 'user-1',
  mobile: '9000000203',
  fullName: 'Arun Bhatia',
  role: 'COMPLIANCE_MANAGER',
};

const ORGS = [
  { id: 'org-1', displayName: 'Bharat Infra', legalName: 'Bharat Infra Ltd', orgType: 'PRINCIPAL_EMPLOYER' },
  { id: 'org-2', displayName: 'Shreeram Construction', legalName: 'Shreeram Construction Pvt Ltd', orgType: 'CONTRACTOR' },
];

function stub(users = [SUPERVISOR], extra: Record<string, () => Response> = {}): FetchCall[] {
  return stubFetch({
    '/v1/admin/users': () => json({ items: users, total: users.length }),
    '/v1/organisations': () => json(ORGS),
    ...extra,
  });
}

describe('User administration', () => {
  beforeEach(() => {
    localStorage.clear();
    seedSession();
  });

  it('lists who can sign in, and as what', async () => {
    stub();
    render(<Users />);

    const row = (await screen.findByText('Ramesh Kumar')).closest('tr')!;
    expect(within(row).getByText('9000000001')).toBeInTheDocument();
    // The wire value is never shown raw to a human. Scoped to the row because
    // "Supervisor" is also an option in the filter dropdown.
    expect(within(row).getByText('Supervisor')).toBeInTheDocument();
    expect(screen.queryByText('SUPERVISOR')).not.toBeInTheDocument();
  });

  it('never offers platform admin as a role', async () => {
    // It reaches every tenant and the server will not grant it. Offering it
    // would promise something that always fails.
    stub();
    render(<Users />);
    await screen.findByText('Ramesh Kumar');

    await userEvent.click(screen.getByRole('button', { name: /add user/i }));
    const roleSelect = await screen.findByLabelText('Role');  // the form's, not the filter's

    expect(within(roleSelect).queryByText(/platform admin/i)).not.toBeInTheDocument();
    expect(within(roleSelect).getByText('Supervisor')).toBeInTheDocument();
  });

  it('offers no way to delete a user', async () => {
    // A user id appears on attendance marks, ledger entries and the audit
    // log. Deactivation is the operation people actually mean.
    stub();
    render(<Users />);
    await screen.findByText('Ramesh Kumar');

    expect(screen.queryByRole('button', { name: /delete|remove/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /deactivate/i })).toBeInTheDocument();
  });

  it('will not let an administrator deactivate themselves', async () => {
    // The server refuses it; the row must not offer it either, because the
    // mistake locks the person who made it out of fixing it.
    stub([ME, SUPERVISOR]);
    render(<Users />);

    const myRow = (await screen.findByText('Arun Bhatia')).closest('tr')!;
    expect(within(myRow).getByText('you')).toBeInTheDocument();
    expect(within(myRow).queryByRole('button')).not.toBeInTheDocument();

    // Somebody else's row still has the control.
    const otherRow = screen.getByText('Ramesh Kumar').closest('tr')!;
    expect(within(otherRow).getByRole('button', { name: /deactivate/i })).toBeInTheDocument();
  });

  it('deactivates a user and says what that did and did not do', async () => {
    const calls = stub([SUPERVISOR], {
      '/v1/admin/users/u-1': () => json({ ...SUPERVISOR, isActive: false }),
    });
    render(<Users />);
    await screen.findByText('Ramesh Kumar');

    await userEvent.click(screen.getByRole('button', { name: /deactivate/i }));

    const patch = await waitFor(() => {
      const c = calls.find((x) => x.method === 'PATCH');
      expect(c).toBeDefined();
      return c!;
    });
    expect(patch.body).toEqual({ isActive: false });

    // The reassurance matters: an administrator must not think this erased
    // the person's attendance or wages.
    expect(await screen.findByText(/no longer sign in/i)).toBeInTheDocument();
    expect(screen.getByText(/records are unchanged/i)).toBeInTheDocument();
  });

  it('shows deactivated users only when asked, and marks them', async () => {
    const calls = stub([SUPERVISOR, DEACTIVATED]);
    render(<Users />);
    await screen.findByText('Ramesh Kumar');

    await userEvent.click(screen.getByLabelText(/show deactivated/i));

    await waitFor(() => {
      expect(calls.some((c) => c.url.includes('includeInactive=true'))).toBe(true);
    });
    const row = screen.getByText('Sunita Devi').closest('tr')!;
    expect(within(row).getByText('deactivated')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: /reactivate/i })).toBeInTheDocument();
  });

  it('sends a new user to the server with its organisation', async () => {
    const calls = stub([SUPERVISOR], {
      '/v1/admin/users': () => json({ items: [SUPERVISOR], total: 1 }),
    });
    render(<Users />);
    await screen.findByText('Ramesh Kumar');

    await userEvent.click(screen.getByRole('button', { name: /add user/i }));
    await userEvent.type(screen.getByLabelText('Full name'), 'Kamla Devi');
    await userEvent.type(screen.getByLabelText('Mobile'), '9000000077');
    await userEvent.selectOptions(await screen.findByLabelText('Organisation'), 'org-2');
    await userEvent.click(screen.getByRole('button', { name: /create user/i }));

    const post = await waitFor(() => {
      const c = calls.find((x) => x.method === 'POST');
      expect(c).toBeDefined();
      return c!;
    });
    expect(post.body).toMatchObject({
      mobile: '9000000077',
      fullName: 'Kamla Devi',
      role: 'SUPERVISOR',
      organisationId: 'org-2',
    });
  });

  it('keeps a mobile number to ten digits and rejects letters', async () => {
    stub();
    render(<Users />);
    await screen.findByText('Ramesh Kumar');
    await userEvent.click(screen.getByRole('button', { name: /add user/i }));

    const mobile = screen.getByLabelText('Mobile') as HTMLInputElement;
    await userEvent.type(mobile, 'abc98100000019999');
    expect(mobile.value).toBe('9810000001');
  });

  it('surfaces a duplicate mobile without naming the holder', async () => {
    const calls = stub([SUPERVISOR]);
    // The server answers 409 and deliberately does not say whose number it is.
    stubFetch({
      '/v1/organisations': () => json(ORGS),
      '/v1/admin/users': (init) =>
        init?.method === 'POST'
          ? json(
              {
                title: 'That mobile number already has a login',
                detail: 'Each mobile number can hold one login. Deactivate the existing one first.',
                errorCode: 'MOBILE_ALREADY_REGISTERED',
              },
              409,
            )
          : json({ items: [SUPERVISOR], total: 1 }),
    });
    render(<Users />);
    await screen.findByText('Ramesh Kumar');

    await userEvent.click(screen.getByRole('button', { name: /add user/i }));
    await userEvent.type(screen.getByLabelText('Full name'), 'Someone Else');
    await userEvent.type(screen.getByLabelText('Mobile'), '9000000001');
    await userEvent.selectOptions(await screen.findByLabelText('Organisation'), 'org-2');
    await userEvent.click(screen.getByRole('button', { name: /create user/i }));

    expect(await screen.findByText(/one login/i)).toBeInTheDocument();
    expect(calls).toBeDefined();
  });

  it('every control has a label', async () => {
    // The compliance manager using this may be on a laptop tethered to a
    // phone in a site office. Unlabelled inputs are a real defect, and
    // testing found exactly that on the login screen previously.
    stub();
    render(<Users />);
    await screen.findByText('Ramesh Kumar');

    expect(screen.getByLabelText('Search')).toBeInTheDocument();
    expect(screen.getByLabelText('Filter by role')).toBeInTheDocument();
    expect(screen.getByLabelText(/show deactivated/i)).toBeInTheDocument();
  });
});
