import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Lending } from './Lending';
import { json, seedSession, stubFetch } from '../test/helpers';

/**
 * The lending page shows two audiences' views. The tests pin the line between
 * them: the lender's book is by Shramik ID only, and the platform's anomaly
 * view (with names) says it is never shared.
 */

const METRIC = {
  reportDate: '2026-12-16', advancesDisbursed: 0, disbursedRupees: 0, advancesDue: 0,
  repaidWithin3Days: 0, open: 0, onTimeRate: null, target: 0.97, killLine: 0.9, status: 'NO_DATA',
};

const book = (ghostFlagged: boolean) => ({
  asOf: '2026-12-16',
  wagePeriod: '2026-12',
  lender: 'Demo Lender (MOCK, demonstration only)',
  shared: 'work days and earnings only, by Shramik ID',
  metric: METRIC,
  workers: [
    {
      shramikId: 'SSD-000006', consentedOn: '2026-12-06', daysWorked: 14, daysUnderReview: 0,
      earnedRupees: 7108, underReviewRupees: 0, eligibleRupees: 7108, policyCeilingRupees: 3554,
      limitRupees: 3300, decision: 'OFFER', pOnTime: 0.985,
      reasons: [{ code: 'NO_HISTORY', en: 'no earlier advances' }], advance: null,
    },
    {
      shramikId: 'SSD-900001', consentedOn: '2026-12-06', daysWorked: 3, daysUnderReview: ghostFlagged ? 3 : 0,
      earnedRupees: 2100, underReviewRupees: ghostFlagged ? 2100 : 0, eligibleRupees: ghostFlagged ? 0 : 2100,
      policyCeilingRupees: ghostFlagged ? 0 : 1050, limitRupees: ghostFlagged ? 0 : 700,
      decision: ghostFlagged ? 'DECLINE' : 'OFFER', pOnTime: ghostFlagged ? 0.002 : 0.96,
      reasons: [], advance: null,
    },
  ],
});

const RISK_AFTER = {
  asOf: '2026-12-16',
  scoredAt: '2026-12-19T19:47:54.295Z',
  workers: [
    {
      shramikId: 'SSD-900001', name: 'Rakesh Kumar', site: 'Dwarka Sector 21 — Viaduct', marks: 3,
      modelFlagged: 3, ruleFlagged: 0, maxScore: 0.943, avgScore: 0.943,
      topFeatures: { minutes_after_gate: 679, sync_delay_hours: 29.9, days_since_enrolment: 3,
                     marks_same_device: 3, metres_outside_fence: 0, liveness_failed: 0 },
    },
  ],
};

describe('Lending page', () => {
  it('shows the lender only Shramik IDs, and runs the anomaly model on request', async () => {
    seedSession();
    let scored = false;
    const calls = stubFetch({
      '/v1/advance/lending/book': () => json(book(scored)),
      '/v1/advance/lending/attendance-risk': () =>
        json(scored ? RISK_AFTER : { asOf: '2026-12-16', scoredAt: null, workers: [] }),
      '/v1/advance/lending/score-attendance': () => {
        scored = true;
        return json({ scored: 798, flagged: 38, newlyFlagged: 38, threshold: 0.8, modelVersion: 'v1' }, 201);
      },
    });
    render(<Lending />);

    const ghostRow = (await screen.findByText('SSD-900001')).closest('tr')!;
    expect(within(ghostRow).getByText('₹700')).toBeInTheDocument();
    // The lender's book carries no names.
    expect(screen.queryByText('Rakesh Kumar')).not.toBeInTheDocument();
    expect(screen.getByText(/never shared with the lender/)).toBeInTheDocument();
    expect(screen.getByText(/Not run yet this period/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Run anomaly model' }));

    await screen.findByText(/Anomaly model scored 798 marks/);
    expect(calls.some((c) => c.url.endsWith('/score-attendance') && c.method === 'POST')).toBe(true);
    const after = screen.getAllByText('SSD-900001')[0]!.closest('tr')!;
    expect(within(after).getByText('Declined')).toBeInTheDocument();
    // The platform view names the worker and says why the model caught what the rules missed.
    expect(screen.getByText('Rakesh Kumar')).toBeInTheDocument();
    expect(screen.getByText('0: rules missed it')).toBeInTheDocument();
    expect(screen.getByText(/marked 11 h 19 min after the gate opened/)).toBeInTheDocument();
  });

  it('shows the repayment metric against its target and kill line', async () => {
    seedSession();
    stubFetch({
      '/v1/advance/lending/book': () =>
        json({ ...book(false), metric: { ...METRIC, advancesDisbursed: 1, disbursedRupees: 2000, advancesDue: 1,
                                          repaidWithin3Days: 1, onTimeRate: 1, status: 'ON_TARGET' } }),
      '/v1/advance/lending/attendance-risk': () => json({ asOf: '2026-12-16', scoredAt: null, workers: [] }),
    });
    render(<Lending />);
    expect(await screen.findByTestId('on-time-rate')).toHaveTextContent('100.0%');
    expect(screen.getByText('On target')).toBeInTheDocument();
    expect(screen.getByText(/Target 97%, kill line 90%/)).toBeInTheDocument();
  });
});
