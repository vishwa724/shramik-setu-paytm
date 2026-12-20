/**
 * Row accessors.
 *
 * `noUncheckedIndexedAccess` is on deliberately — it catches real bugs when
 * reading dynamic result sets. These helpers convert a possibly-absent column
 * into an explicit value or an explicit null, so call sites stay readable
 * without resorting to non-null assertions everywhere.
 */
import { ProblemException } from './problem';

/** A column that must be present. Throws if the query shape is wrong. */
export function str(row: Record<string, unknown>, col: string): string {
  const v = row[col];
  if (v === undefined || v === null) {
    throw new ProblemException(
      'INTERNAL_ERROR', 500, 'Unexpected result shape',
      `Column "${col}" was absent from the result set.`,
    );
  }
  return String(v);
}

/** A nullable column. Absent and SQL NULL both collapse to null. */
export function nstr(row: Record<string, unknown>, col: string): string | null {
  const v = row[col];
  return v === undefined || v === null ? null : String(v);
}

export function num(row: Record<string, unknown>, col: string): number {
  return Number(str(row, col));
}
