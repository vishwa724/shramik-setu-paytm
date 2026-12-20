/**
 * Statutory citations for generated registers.
 *
 * An inspector's first question about any document is which provision it
 * answers to. Being able to answer instantly is worth more than the document.
 *
 * ⚠ CURRENCY WARNING
 * All four Labour Codes came into force on 21 November 2025 and state rules
 * were still being notified through 2026. These citations name the Code and
 * the state rule set; they are NOT a substitute for checking the current
 * notification before a filing.
 *
 * The repealed Acts (CLRA 1970, BOCW 1996, Minimum Wages 1948, Payment of
 * Wages 1936) are recorded only so that a register produced for a period
 * before commencement can still cite what applied at the time.
 */
import type { RegisterType } from './compliance.dto';

export interface StatutoryCitation {
  /** Primary Code the register answers to. */
  code: string;
  /** Provision or rule reference, where a specific one applies. */
  provision?: string;
  /** State rule set, which differs materially between states. */
  stateRule?: string;
}

/** The date the four Labour Codes came into force. */
export const LABOUR_CODES_COMMENCEMENT = '2025-11-21';

const CODE_BY_REGISTER: Record<RegisterType, StatutoryCitation[]> = {
  MUSTER_ROLL: [
    {
      code: 'Occupational Safety, Health and Working Conditions Code, 2020',
      provision: 'Maintenance of registers of workers',
    },
    {
      code: 'Code on Wages, 2019',
      provision: 'Register of persons employed and attendance',
    },
  ],
  WAGE_REGISTER: [
    {
      code: 'Code on Wages, 2019',
      provision: 'Register of wages; payment within the wage period',
    },
  ],
  DEDUCTION_REGISTER: [
    {
      code: 'Code on Wages, 2019',
      provision: 'Permissible deductions and aggregate limits',
    },
  ],
  OVERTIME_REGISTER: [
    {
      code: 'Occupational Safety, Health and Working Conditions Code, 2020',
      provision: 'Overtime hours and payment at the prescribed rate',
    },
    { code: 'Code on Wages, 2019', provision: 'Overtime wages' },
  ],
  REGISTER_OF_WORKERS: [
    {
      code: 'Occupational Safety, Health and Working Conditions Code, 2020',
      provision: 'Register of workers; inter-State migrant workers',
    },
  ],
  ADVANCES_REGISTER: [
    {
      code: 'Code on Wages, 2019',
      provision: 'Advances and their recovery',
    },
  ],
};

/**
 * State rule sets.
 *
 * PLACEHOLDER NAMES. Each state notified its own rules on its own timetable;
 * before a filing, replace these with the exact notification number and date
 * for that state. This is the same discipline the minimum-wage seed data
 * carries, and for the same reason.
 */
const STATE_RULES: Partial<Record<string, string>> = {
  DL: 'Delhi rules under the Labour Codes (VERIFY NOTIFICATION)',
  HR: 'Haryana rules under the Labour Codes (VERIFY NOTIFICATION)',
  UP: 'Uttar Pradesh rules under the Labour Codes (VERIFY NOTIFICATION)',
  BR: 'Bihar rules under the Labour Codes (VERIFY NOTIFICATION)',
  MH: 'Maharashtra rules under the Labour Codes (VERIFY NOTIFICATION)',
  KA: 'Karnataka rules under the Labour Codes (VERIFY NOTIFICATION)',
};

/** Citations for a register type, in a given state, for a given period. */
export function statutoryBasis(
  type: RegisterType,
  state: string,
  period: string,
): string[] {
  const citations = CODE_BY_REGISTER[type] ?? [];
  const out = citations.map((c) =>
    c.provision ? `${c.code} — ${c.provision}` : c.code,
  );

  const stateRule = STATE_RULES[state];
  if (stateRule) out.push(stateRule);

  // A register covering a period before commencement must cite what actually
  // applied then, not what applies now.
  const periodStart = `${period}-01`;
  if (periodStart < LABOUR_CODES_COMMENCEMENT) {
    out.push(
      'Period predates commencement of the Labour Codes on 21 November 2025; ' +
        'the repealed Acts applied for this period.',
    );
  }
  return out;
}
