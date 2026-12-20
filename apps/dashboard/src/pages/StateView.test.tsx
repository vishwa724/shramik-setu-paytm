import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StateView } from './StateView';
import { json, seedSession, stubFetch } from '../test/helpers';

const PERIOD = { from: '2026-09-21', to: '2026-12-20' };

describe('State view', () => {
  it('shows a source state where its workers are, with no names', async () => {
    seedSession();
    stubFetch({
      '/v1/jurisdiction/overview': () => json({
        jurisdiction: 'BR', role: 'SOURCE', period: PERIOD, workers: 38, sites: 2,
        contractors: 2, daysWorked: 1207, hoursWorked: 9512, wagesAccruedPaise: 81591875,
        note: 'Citizens of this state, wherever they are working.',
      }),
      '/v1/jurisdiction/corridor': () => json({
        jurisdiction: 'BR', direction: 'OUTBOUND', period: PERIOD,
        legs: [
          { state: 'HR', district: 'Gurugram', workers: 10, daysWorked: 342 },
          { state: 'DL', district: 'South West Delhi', workers: 28, daysWorked: 865 },
        ],
      }),
    });
    render(<StateView />);
    expect(await screen.findByText(/Bihar: our workers, wherever they work/)).toBeTruthy();
    expect(screen.getByText('₹8,15,919')).toBeTruthy();
    const rows = screen.getAllByRole('row');
    // Largest corridor first.
    expect(rows[1]?.textContent).toContain('South West Delhi');
    expect(screen.getByText(/No worker is named on this page/)).toBeTruthy();
  });

  it('shows a destination state where its workers come from', async () => {
    seedSession();
    stubFetch({
      '/v1/jurisdiction/overview': () => json({
        jurisdiction: 'DL', role: 'DESTINATION', period: PERIOD, workers: 43, sites: 1,
        contractors: 1, daysWorked: 1378, hoursWorked: 10836, wagesAccruedPaise: 104716625,
        note: 'Work recorded on sites in this state, whoever the employer.',
      }),
      '/v1/jurisdiction/corridor': () => json({
        jurisdiction: 'DL', direction: 'INBOUND', period: PERIOD,
        legs: [{ state: 'UP', district: 'Deoria', workers: 5, daysWorked: 170 }],
      }),
    });
    render(<StateView />);
    expect(await screen.findByText(/Delhi: work done in this state/)).toBeTruthy();
    expect(screen.getByText('Home district')).toBeTruthy();
    expect(screen.getByText('Uttar Pradesh')).toBeTruthy();
  });
});
