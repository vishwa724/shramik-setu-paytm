import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Flagged } from './Flagged';
import { json, seedSession, stubFetch, type FetchCall } from '../test/helpers';

/**
 * The review queue.
 *
 * This screen decides whether the platform's fraud-detection claim is real or
 * decorative, and it is also where the platform is most capable of doing harm:
 * a reviewer primed toward suspicion will escalate ordinary days, and the
 * person who suffers that is the worker, not the contractor.
 *
 * So the tests here are as much about framing as function.
 */

const OFF_SITE = {
  id: 'evt-1',
  workDate: '2026-08-02',
  workerName: 'Ramesh Kumar',
  shramikId: 'SS-HR-8F3A2K',
  contractorName: 'Suresh Labour Contractors',
  siteName: 'Sector 62 Tower B',
  status: 'PRESENT',
  hoursWorked: 8,
  anomalyFlags: ['OUTSIDE_GEOFENCE'],
  explanations: [
    'Marked away from the site boundary. Often legitimate — a worker sent to ' +
      'another location — but worth asking the supervisor.',
  ],
  capturedAt: '2026-08-02T02:30:00.000Z',
  syncedAt: '2026-08-02T03:00:00.000Z',
  geoAccuracyM: 12,
  accruedDisplay: '₹700.00',
  workerConfirmed: null as boolean | null,
  reviewedAt: null as string | null,
  reviewOutcome: null as string | null,
};

function stubQueue(
  items: (typeof OFF_SITE)[],
  onReview?: (init?: RequestInit) => Response,
): FetchCall[] {
  return stubFetch({
    '/v1/compliance/flagged/': onReview ?? (() => json({ ok: true }, 201)),
    '/v1/compliance/flagged': () =>
      json({ items, unreviewedTotal: items.filter((i) => !i.reviewedAt).length }),
  });
}

describe('Flagged review queue', () => {
  it('explains a flag in plain language rather than showing a raw code', async () => {
    seedSession();
    stubQueue([OFF_SITE]);
    render(<Flagged />);

    await screen.findByText('Ramesh Kumar');

    // A compliance manager is not a systems engineer. The raw enum tells her
    // nothing she can act on.
    expect(
      screen.getByText(/Marked away from the site boundary/i),
    ).toBeInTheDocument();
    expect(screen.queryByText('OUTSIDE_GEOFENCE')).not.toBeInTheDocument();
  });

  it('frames the queue as questions, not accusations', async () => {
    seedSession();
    stubQueue([OFF_SITE]);
    render(<Flagged />);

    await screen.findByText('Ramesh Kumar');
    expect(
      screen.getByText(/A flag is a question, not an accusation/i),
    ).toBeInTheDocument();
  });

  it('offers the innocent explanation before the fraud escalation', async () => {
    seedSession();
    stubQueue([OFF_SITE]);
    const { container } = render(<Flagged />);

    await screen.findByText('Ramesh Kumar');

    const buttons = [...container.querySelectorAll('button')].map(
      (b) => b.textContent ?? '',
    );
    const benign = buttons.findIndex((t) => /Explained/i.test(t));
    const fraud = buttons.findIndex((t) => /suspected fraud/i.test(t));

    expect(benign).toBeGreaterThanOrEqual(0);
    expect(fraud).toBeGreaterThanOrEqual(0);
    // Putting fraud first primes the reviewer toward suspicion, and the person
    // who pays for that is the worker.
    expect(benign).toBeLessThan(fraud);
  });

  it('says plainly that reviewing does not change the wage', async () => {
    seedSession();
    stubQueue([OFF_SITE]);
    render(<Flagged />);

    await screen.findByText('Ramesh Kumar');
    expect(
      screen.getByText(/does not change the worker's wage/i),
    ).toBeInTheDocument();
    // The wage that was actually accrued is shown, so the reviewer knows what
    // is and is not at stake.
    expect(screen.getByText(/₹700\.00/)).toBeInTheDocument();
  });

  it('submits a benign review and refreshes the queue', async () => {
    seedSession();
    const calls = stubQueue([OFF_SITE]);
    render(<Flagged />);
    await screen.findByText('Ramesh Kumar');

    await userEvent.click(screen.getByRole('button', { name: /Explained/i }));

    await waitFor(() => {
      const review = calls.find((c) => c.method === 'POST');
      expect(review).toBeTruthy();
      expect(review!.url).toContain('/v1/compliance/flagged/evt-1/review');
      expect(review!.url).toContain('workDate=2026-08-02');
      expect(review!.body).toMatchObject({ outcome: 'LEGITIMATE' });
    });
  });

  it('asks for a reason before escalating, instead of letting the server reject it', async () => {
    seedSession();
    const calls = stubQueue([OFF_SITE]);
    render(<Flagged />);
    await screen.findByText('Ramesh Kumar');

    await userEvent.click(
      screen.getByRole('button', { name: /suspected fraud/i }),
    );

    // Nothing is sent yet — an escalation with no reason is unusable by
    // whoever receives it, so the note is collected first.
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(
      await screen.findByPlaceholderText(/What did you find/i),
    ).toBeInTheDocument();

    await userEvent.type(
      screen.getByPlaceholderText(/What did you find/i),
      'Worker was at home; supervisor confirmed',
    );
    await userEvent.click(
      screen.getByRole('button', { name: /suspected fraud/i }),
    );

    await waitFor(() => {
      const review = calls.find((c) => c.method === 'POST');
      expect(review!.body).toMatchObject({
        outcome: 'SUSPECTED_FRAUD',
        note: 'Worker was at home; supervisor confirmed',
      });
    });
  });

  it('gives a worker’s own dispute the most prominence on the card', async () => {
    seedSession();
    stubQueue([{ ...OFF_SITE, workerConfirmed: false }]);
    render(<Flagged />);

    await screen.findByText('Ramesh Kumar');
    // The worker's own answer is the strongest signal available and must not
    // be a footnote beside the machine's suspicion.
    expect(
      screen.getByText(/The worker disputes this record/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/strongest signal on the card/i),
    ).toBeInTheDocument();
  });

  it('notes when a poor GPS fix makes the location check unreliable', async () => {
    seedSession();
    stubQueue([{ ...OFF_SITE, geoAccuracyM: 480 }]);
    render(<Flagged />);

    await screen.findByText('Ramesh Kumar');
    // Without this, a 480 m accuracy reading looks like damning evidence of
    // off-site marking when it is evidence of nothing.
    expect(screen.getByText(/GPS accuracy was 480 m/i)).toBeInTheDocument();
  });

  it('shows an already-reviewed entry without action buttons', async () => {
    seedSession();
    stubQueue([
      {
        ...OFF_SITE,
        reviewedAt: '2026-08-02T09:00:00.000Z',
        reviewOutcome: 'LEGITIMATE',
      },
    ]);
    const { container } = render(<Flagged />);

    await screen.findByText('Ramesh Kumar');
    // Scope to the card, and match the outcome element exactly: the filter
    // checkbox says "reviewed" and the explanation text contains "legitimate".
    const card = screen.getByText('Ramesh Kumar').closest<HTMLElement>('.card')!;
    expect(within(card).getByText(/^Reviewed/i)).toBeInTheDocument();
    expect(
      within(card).getByText((_, el) => el?.tagName === 'STRONG' && el.textContent === 'legitimate'),
    ).toBeInTheDocument();

    const buttons = [...container.querySelectorAll('button')].map((b) => b.textContent ?? '');
    expect(buttons.some((t) => /Explained/i.test(t))).toBe(false);
  });

  it('distinguishes a clean queue from a broken screen', async () => {
    seedSession();
    stubQueue([]);
    render(<Flagged />);

    // "Nothing here" must not read as "something went wrong".
    expect(await screen.findByText(/Nothing to review/i)).toBeInTheDocument();
    expect(
      screen.getByText(/attendance is clean, or nothing has been marked/i),
    ).toBeInTheDocument();
  });

  it('surfaces a server error instead of showing an empty queue', async () => {
    seedSession();
    stubFetch({
      '/v1/compliance/flagged': () =>
        json(
          { title: 'Not permitted', detail: 'Outside your chain.', errorCode: 'FORBIDDEN' },
          403,
        ),
    });
    render(<Flagged />);

    // Silently showing "nothing to review" on an error would tell a compliance
    // manager her site is clean when it may not be.
    expect(await screen.findByText(/Outside your chain/i)).toBeInTheDocument();
  });

  it('scopes the request to a site when one is given', async () => {
    seedSession();
    const calls = stubQueue([OFF_SITE]);
    render(<Flagged siteId="site-42" />);

    await screen.findByText('Ramesh Kumar');
    expect(calls[0]!.url).toContain('siteId=site-42');
  });

  it('can include entries already reviewed', async () => {
    seedSession();
    const calls = stubQueue([OFF_SITE]);
    render(<Flagged />);
    await screen.findByText('Ramesh Kumar');

    await userEvent.click(screen.getByRole('checkbox'));

    await waitFor(() => {
      expect(
        calls.some((c) => c.url.includes('includeReviewed=true')),
      ).toBe(true);
    });
  });

  it('shows every flag on a multiply-flagged mark', async () => {
    seedSession();
    stubQueue([
      {
        ...OFF_SITE,
        anomalyFlags: ['OUTSIDE_GEOFENCE', 'BACKDATED'],
        explanations: [
          'Marked away from the site boundary.',
          'Synced well after the shift.',
        ],
      },
    ]);
    render(<Flagged />);

    await screen.findByText('Ramesh Kumar');
    const card = screen.getByText('Ramesh Kumar').closest<HTMLElement>('.card')!;
    expect(within(card).getByText(/outside geofence/i)).toBeInTheDocument();
    expect(within(card).getByText(/backdated/i)).toBeInTheDocument();
    expect(within(card).getByText(/Synced well after the shift/i)).toBeInTheDocument();
  });
});
