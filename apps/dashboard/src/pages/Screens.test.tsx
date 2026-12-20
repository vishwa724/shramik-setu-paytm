import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Sites } from './Sites';
import { Contractors } from './Contractors';
import { Login } from './Login';
import { json, seedSession, stubFetch, type FetchCall } from '../test/helpers';

const SITE = {
  id: 'site-1',
  name: 'Sector 62 Tower B',
  district: 'Gurugram',
  state: 'HR',
  status: 'ACTIVE',
  activeWorkers: 48,
  wageCycle: 'MONTHLY',
  wageDueDay: 7,
};

const HEADCOUNT = {
  siteId: 'site-1',
  date: '2026-08-02',
  deployedCount: 48,
  presentToday: 44,
  inductionPending: 0,
  flaggedToday: 0,
};

const withRouter = (ui: React.ReactElement) =>
  render(<MemoryRouter>{ui}</MemoryRouter>);

/* ═══════════════════════════ Sites ═══════════════════════════ */

describe('Sites overview', () => {
  it('answers "who is on my site right now"', async () => {
    seedSession();
    stubFetch({
      '/v1/sites': () => json([SITE]),
      '/v1/attendance/headcount/': () => json(HEADCOUNT),
    });
    withRouter(<Sites />);

    await screen.findByText('Sector 62 Tower B');
    const card = screen.getByText('Sector 62 Tower B').closest<HTMLElement>('.card')!;
    expect(within(card).getByText('44')).toBeInTheDocument();
    expect(within(card).getByText(/present (today|Saturday)/)).toBeInTheDocument();
    expect(within(card).getByText('48')).toBeInTheDocument();
  });

  it('surfaces missing inductions rather than burying them', async () => {
    seedSession();
    stubFetch({
      '/v1/sites': () => json([SITE]),
      '/v1/attendance/headcount/': () => json({ ...HEADCOUNT, inductionPending: 6 }),
    });
    withRouter(<Sites />);

    // A missing induction is a statutory gap and the first document anyone
    // asks for after an accident, so it belongs on the card, not in a report.
    expect(
      await screen.findByText(/6 workers with no recorded induction/i),
    ).toBeInTheDocument();
  });

  it('says nothing about inductions when none are missing', async () => {
    seedSession();
    stubFetch({
      '/v1/sites': () => json([SITE]),
      '/v1/attendance/headcount/': () => json(HEADCOUNT),
    });
    withRouter(<Sites />);

    await screen.findByText('Sector 62 Tower B');
    expect(screen.queryByText(/no recorded induction/i)).not.toBeInTheDocument();
  });

  it('still renders sites when one headcount call fails', async () => {
    seedSession();
    stubFetch({
      '/v1/sites': () => json([SITE, { ...SITE, id: 'site-2', name: 'Tower C' }]),
      '/v1/attendance/headcount/site-1': () => json(HEADCOUNT),
      '/v1/attendance/headcount/site-2': () => json({ title: 'boom' }, 500),
    });
    withRouter(<Sites />);

    // One slow or broken site must not blank the whole page.
    expect(await screen.findByText('Sector 62 Tower B')).toBeInTheDocument();
    expect(screen.getByText('Tower C')).toBeInTheDocument();
  });

  it('distinguishes "no sites yet" from a failure', async () => {
    seedSession();
    stubFetch({ '/v1/sites': () => json([]) });
    withRouter(<Sites />);

    expect(await screen.findByText(/No sites yet/i)).toBeInTheDocument();
    expect(
      screen.getByText(/created by your employer administrator/i),
    ).toBeInTheDocument();
  });
});

/* ═══════════════════════ Contractors ═══════════════════════ */

const SCORE = {
  contractorId: 'con-1',
  contractorName: 'Suresh Labour Contractors',
  licenceNumber: 'HR/CL/2026/4471',
  licenceExpiry: null as string | null,
  activeWorkers: 48,
  expectedMarks: 240,
  actualMarks: 228,
  captureRate: 95,
  flaggedMarks: 3,
  unreviewedFlags: 0,
  minWageBreaches: 0,
  workersWithoutInduction: 0,
  score: 92,
};

describe('Contractor scorecard', () => {
  it('shows the evidence a contractor cannot self-report', async () => {
    seedSession();
    stubFetch({ '/v1/compliance/contractor-scores': () => json([SCORE]) });
    render(<Contractors />);

    await screen.findByText('Suresh Labour Contractors');
    expect(screen.getByText('92')).toBeInTheDocument();
    expect(screen.getByText(/95%/)).toBeInTheDocument();
    expect(screen.getByText(/228\/240/)).toBeInTheDocument();
  });

  it('makes a minimum-wage breach visually unmissable', async () => {
    seedSession();
    stubFetch({
      '/v1/compliance/contractor-scores': () =>
        json([{ ...SCORE, minWageBreaches: 3, score: 41 }]),
    });
    render(<Contractors />);

    await screen.findByText('Suresh Labour Contractors');
    const cell = screen.getByText('3');
    // A wage below the notified floor is the worst thing on this table by an
    // order of magnitude and must not read like any other number.
    expect(cell).toHaveStyle({ fontWeight: '600' });
  });

  it('flags an expired contractor licence', async () => {
    seedSession();
    stubFetch({
      '/v1/compliance/contractor-scores': () =>
        json([{ ...SCORE, licenceExpiry: '2020-01-01' }]),
    });
    render(<Contractors />);

    await screen.findByText('Suresh Labour Contractors');
    expect(screen.getByText(/expired/i)).toBeInTheDocument();
  });

  it('orders worst first, because that is where the exposure is', async () => {
    seedSession();
    stubFetch({
      '/v1/compliance/contractor-scores': () =>
        json([
          { ...SCORE, contractorId: 'c-bad', contractorName: 'Weak Contractors', score: 38 },
          { ...SCORE, contractorId: 'c-ok', contractorName: 'Solid Contractors', score: 95 },
        ]),
    });
    render(<Contractors />);

    await screen.findByText('Weak Contractors');
    // The server already sorts; this asserts the table preserves that order
    // rather than re-sorting alphabetically.
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Weak Contractors');
  });

  it('explains an empty scorecard', async () => {
    seedSession();
    stubFetch({ '/v1/compliance/contractor-scores': () => json([]) });
    render(<Contractors />);

    expect(await screen.findByText(/No contractor activity yet/i)).toBeInTheDocument();
  });
});

/* ═══════════════════════════ Login ═══════════════════════════ */

describe('Login', () => {
  const otpOk = (over: Record<string, unknown> = {}) =>
    json({ challengeId: 'c1', expiresInSec: 300, channel: 'SMS', usedFallback: false, ...over });

  it('offers the voice option with the same weight as SMS', () => {
    stubFetch({});
    render(<Login onSignedIn={() => {}} />);

    // For anyone who cannot read an SMS this is the only channel that works.
    // Hiding it behind "having trouble?" makes it invisible to them.
    expect(screen.getByRole('button', { name: /Send code by SMS/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Call me instead/i })).toBeInTheDocument();
  });

  it('will not send until the number is ten digits', async () => {
    stubFetch({ '/v1/auth/otp': () => otpOk() });
    render(<Login onSignedIn={() => {}} />);

    const input = screen.getByLabelText(/mobile number/i);
    await userEvent.type(input, '98100');
    expect(screen.getByRole('button', { name: /Send code by SMS/i })).toBeDisabled();

    await userEvent.type(input, '12345');
    expect(screen.getByRole('button', { name: /Send code by SMS/i })).toBeEnabled();
  });

  it('strips non-digits from the number', async () => {
    stubFetch({ '/v1/auth/otp': () => otpOk() });
    render(<Login onSignedIn={() => {}} />);

    const input = screen.getByLabelText(/mobile number/i) as HTMLInputElement;
    await userEvent.type(input, '98-100 12345');
    expect(input.value).toBe('9810012345');
  });

  it('requests a voice call when asked', async () => {
    const calls: FetchCall[] = stubFetch({
      '/v1/auth/otp': () => otpOk({ channel: 'VOICE' }),
    });
    render(<Login onSignedIn={() => {}} />);

    await userEvent.type(screen.getByLabelText(/mobile number/i), '9810012345');
    await userEvent.click(screen.getByRole('button', { name: /Call me instead/i }));

    await waitFor(() => {
      expect(calls[0]!.body).toMatchObject({ preferVoice: true });
    });
    expect(
      await screen.findByText(/We are calling 9810012345 and will read out the code/i),
    ).toBeInTheDocument();
  });

  it('says honestly when delivery fell back to another channel', async () => {
    stubFetch({ '/v1/auth/otp': () => otpOk({ channel: 'VOICE', usedFallback: true }) });
    render(<Login onSignedIn={() => {}} />);

    await userEvent.type(screen.getByLabelText(/mobile number/i), '9810012345');
    await userEvent.click(screen.getByRole('button', { name: /Send code by SMS/i }));

    // Telling someone to watch for an SMS that never arrives wastes five
    // minutes of a code's life.
    expect(
      await screen.findByText(/could not send an SMS, so we are calling/i),
    ).toBeInTheDocument();
  });

  it('signs in on a correct code', async () => {
    const onSignedIn = vi.fn();
    stubFetch({
      '/v1/auth/otp': () => otpOk(),
      '/v1/auth/verify': () =>
        json({
          accessToken: 'a1',
          refreshToken: 'r1',
          expiresInSec: 900,
          principal: { userId: 'u1', role: 'COMPLIANCE_MANAGER', organisationId: 'o1' },
        }),
    });
    render(<Login onSignedIn={onSignedIn} />);

    await userEvent.type(screen.getByLabelText(/mobile number/i), '9810012345');
    await userEvent.click(screen.getByRole('button', { name: /Send code by SMS/i }));

    await userEvent.type(await screen.findByLabelText(/Six-digit code/i), '123456');
    await userEvent.click(screen.getByRole('button', { name: /^Sign in$/i }));

    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
  });

  it('reports a wrong code without losing the challenge', async () => {
    stubFetch({
      '/v1/auth/otp': () => otpOk(),
      '/v1/auth/verify': () =>
        json(
          {
            title: 'Invalid or expired verification code',
            detail: 'Request a new code and try again.',
            errorCode: 'UNAUTHENTICATED',
          },
          401,
        ),
    });
    render(<Login onSignedIn={() => {}} />);

    await userEvent.type(screen.getByLabelText(/mobile number/i), '9810012345');
    await userEvent.click(screen.getByRole('button', { name: /Send code by SMS/i }));

    await userEvent.type(await screen.findByLabelText(/Six-digit code/i), '000000');
    await userEvent.click(screen.getByRole('button', { name: /^Sign in$/i }));

    expect(await screen.findByText(/Request a new code/i)).toBeInTheDocument();
    // Still on the code screen, so a typo does not cost a fresh SMS.
    expect(screen.getByRole('button', { name: /^Sign in$/i })).toBeInTheDocument();
  });

  it('shows a rate-limit message as guidance, not an error to retry', async () => {
    stubFetch({
      '/v1/auth/otp': () =>
        json(
          {
            title: 'Too many verification codes requested',
            detail: 'Please wait 15 minutes before requesting another code.',
            errorCode: 'RATE_LIMITED',
          },
          429,
        ),
    });
    render(<Login onSignedIn={() => {}} />);

    await userEvent.type(screen.getByLabelText(/mobile number/i), '9810012345');
    await userEvent.click(screen.getByRole('button', { name: /Send code by SMS/i }));

    expect(await screen.findByText(/wait 15 minutes/i)).toBeInTheDocument();
  });

  it('exposes the development code only when the server sends one', async () => {
    stubFetch({ '/v1/auth/otp': () => otpOk({ devCode: '482913' }) });
    render(<Login onSignedIn={() => {}} />);

    await userEvent.type(screen.getByLabelText(/mobile number/i), '9810012345');
    await userEvent.click(screen.getByRole('button', { name: /Send code by SMS/i }));

    // The server withholds devCode in production, so this panel simply never
    // appears there.
    expect(await screen.findByText(/Development build — code is 482913/i)).toBeInTheDocument();
  });
});
