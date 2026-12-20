import { z } from 'zod';

export const LOOKUP_BASES = [
  'ACCIDENT_OR_DEATH_CLAIM',
  'FAMILY_REPORTED_MISSING',
  'GRIEVANCE_RAISED',
  'WORKER_REQUEST',
  'WELFARE_SCHEME_CHECK',
  'COURT_OR_STATUTORY_ORDER',
] as const;

/**
 * Naming one worker.
 *
 * The reason is required and has a floor on its length, because a basis code
 * on its own tells a later auditor nothing about whether the lookup was
 * warranted. The point of the record is that somebody can read it back and
 * disagree.
 */
export const LookupSchema = z.object({
  /** Shramik ID or worker uuid. */
  worker: z.string().trim().min(3).max(64),
  basis: z.enum(LOOKUP_BASES),
  reason: z.string().trim().min(10).max(2000),
  /** Claim, FIR or file number, where there is one. */
  reference: z.string().trim().max(120).optional(),
  /** The date the record is being asked about. */
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export type LookupDto = z.infer<typeof LookupSchema>;
