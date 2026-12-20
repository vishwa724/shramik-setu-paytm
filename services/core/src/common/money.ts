/**
 * Money — integer paise, always.
 *
 * Never a float. Never a JS number used for arithmetic on rupees. Floating
 * point rupee arithmetic is the most common cause of financial data corruption
 * in Indian fintech and it is entirely avoidable.
 *
 * The branded type means a bare `number` cannot be passed where Paise is
 * expected, so the compiler catches the mistake rather than a reconciliation
 * report three weeks later.
 */

declare const brand: unique symbol;

export type Paise = number & { readonly [brand]: 'Paise' };

const MAX_SAFE_PAISE = Number.MAX_SAFE_INTEGER; // ~₹90,07,19,92,54,740

export class MoneyError extends Error {}

/** Construct Paise from an integer. Rejects floats and unsafe magnitudes. */
export function paise(value: number): Paise {
  if (!Number.isInteger(value)) {
    throw new MoneyError(
      `Money must be an integer number of paise, received ${value}. ` +
        `Rupee amounts must be converted with rupeesToPaise() at the boundary.`,
    );
  }
  if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_SAFE_PAISE) {
    throw new MoneyError(`Money magnitude ${value} exceeds safe integer range`);
  }
  return value as Paise;
}

export const ZERO = paise(0);

/**
 * Convert a rupee amount to paise at a system boundary (a form, a partner
 * payload). Rounds half-up to the nearest paisa, because a rupee value with
 * more than two decimals is always a client formatting artefact.
 */
export function rupeesToPaise(rupees: number): Paise {
  if (!Number.isFinite(rupees)) {
    throw new MoneyError(`Cannot convert non-finite value ${rupees} to paise`);
  }
  return paise(Math.round(rupees * 100));
}

export function add(a: Paise, b: Paise): Paise {
  return paise(a + b);
}

export function subtract(a: Paise, b: Paise): Paise {
  return paise(a - b);
}

/**
 * Multiply by a rational factor (e.g. overtime at 1.5x, a half day at 0.5).
 * Rounds half-up, deliberately in the worker's favour at the half-paisa.
 */
export function multiply(amount: Paise, factor: number): Paise {
  if (!Number.isFinite(factor)) {
    throw new MoneyError(`Cannot multiply money by ${factor}`);
  }
  return paise(Math.round(amount * factor));
}

/** Integer division, e.g. a monthly rate to a daily equivalent over 26 days. */
export function divide(amount: Paise, divisor: number): Paise {
  if (!Number.isFinite(divisor) || divisor === 0) {
    throw new MoneyError(`Cannot divide money by ${divisor}`);
  }
  return paise(Math.round(amount / divisor));
}

export function isNegative(a: Paise): boolean {
  return a < 0;
}

export function compare(a: Paise, b: Paise): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Format for display to a human. Indian digit grouping (lakh/crore), which is
 * what a worker, a supervisor and a labour inspector all expect to read.
 */
export function formatRupees(amount: Paise): string {
  const negative = amount < 0;
  const abs = Math.abs(amount);
  const rupees = Math.floor(abs / 100);
  const paisaPart = abs % 100;

  const s = String(rupees);
  let grouped: string;
  if (s.length <= 3) {
    grouped = s;
  } else {
    const last3 = s.slice(-3);
    const rest = s.slice(0, -3);
    grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3;
  }

  return `${negative ? '-' : ''}₹${grouped}.${String(paisaPart).padStart(2, '0')}`;
}

/**
 * Postgres bigint arrives from `pg` as a string to avoid precision loss.
 * Parse it deliberately rather than letting an implicit coercion through.
 */
export function fromDbBigint(value: string | number | null | undefined): Paise {
  if (value === null || value === undefined) return ZERO;
  if (typeof value === 'number') return paise(value);
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new MoneyError(`Database value ${value} is not a safe integer paise amount`);
  }
  return paise(n);
}
